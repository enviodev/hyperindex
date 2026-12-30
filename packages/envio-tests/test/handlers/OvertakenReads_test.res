open Vitest

// A handler that starts before the turn of its event may wait long for an answer of storage. The
// answer lacks what earlier events store meanwhile, and may have rows that a reorg took back.
let proxyPort = 18839
let proxy = PostgresOutage.serveDuringSuite(~port=proxyPort)

let scenario = Scenario.make(
  // Each block is a batch, so memory soon lets go of what an earlier one stored.
  ~configYaml=`
name: overtaken-reads
full_batch_size: 1
rollback_on_reorg: true
storage:
  postgres: true
contracts:
  - name: Pool
    events:
      - event: Price(uint256 price)
      - event: Hold(bool moves)
      - event: Noise(uint256 id)
      - event: Read(uint256 id)
      - event: ReadById(uint256 id)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Pool
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Token {
  id: ID!
  pool: String! @index
  price: Int!
}

type Other {
  id: ID!
}

type Seen {
  id: ID!
  prices: [Int!]!
}
`,
  ~handlers=`
import { indexer } from "envio";

const shared = globalThis as any;

indexer.onEvent({ contract: "Pool", event: "Price" }, async ({ event, context }) => {
  const price = Number(event.params.price);
  context.Token.set({ id: "token", pool: "hot", price });
  context.Token.set({ id: "never moved", pool: "own", price });
});

// Goes on once the test says so, and may move the token to another pool.
indexer.onEvent({ contract: "Pool", event: "Hold" }, async ({ event, context }) => {
  await shared.goOn;
  if (event.params.moves) context.Token.set({ id: "token", pool: "cold", price: 1 });
});

indexer.onEvent({ contract: "Pool", event: "Noise" }, async ({ event, context }) => {
  context.Other.set({ id: event.params.id.toString() });
  context.Token.set({ id: "noise " + event.params.id, pool: "own", price: 0 });
});

indexer.onEvent({ contract: "Pool", event: "Read" }, async ({ event, context }) => {
  const tokens = await context.Token.getWhere({ pool: { _eq: "hot" } });
  context.Seen.set({ id: event.params.id.toString(), prices: tokens.map(({ price }) => price) });
});

indexer.onEvent({ contract: "Pool", event: "ReadById" }, async ({ event, context }) => {
  const token = await context.Token.get("never moved");
  context.Seen.set({ id: event.params.id.toString(), prices: token ? [token.price] : [] });
});
`,
)

// Returns what lets the Hold events go on.
let holdEvents: unit => unit => unit = %raw(`() => {
  const { promise, resolve } = Promise.withResolvers();
  globalThis.goOn = promise;
  return () => resolve();
}`)

external toParam: 'a => unknown = "%identity"
let item = (~event, ~block, params): ScriptedSource.itemMock => {
  event: `Pool.${event}`,
  blockNumber: block,
  logIndex: 0,
  params: Dict.fromArray(params),
}
let price = value => [("price", value->BigInt.fromInt->toParam)]
let id = value => [("id", value->BigInt.fromInt->toParam)]
let moves = value => [("moves", value->toParam)]

type seen = {id: string, prices: array<int>}

describe("The answer to a read that others overtook", () => {
  let respond = async (source: ScriptedSource.t, ~from, ~block, items) => {
    source.resolveGetHeightOrThrow(block)
    await source.expectItemsQueries([
      {fromBlock: from, reply: Respond({items, latestFetchedBlockNumber: block})},
    ])
  }
  scenario->Scenario.it(
    "doesn't bring back a row an event moved since",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the read is under way while other events are handled.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    // Room for the rows of a few events, and not of many: memory lets go of them soon.
    ~inMemoryObjectsTarget=1,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      let proxy = proxy()
      await source->respond(~from=1, ~block=1, [item(~event="Price", ~block=1, price(1))])
      await indexer.getBatchWritePromise()
      // After the restart only storage has the rows.
      let indexer = await indexer.restart()

      let goOn = holdEvents()
      proxy.holdFilterReads(~table="Token")
      await source->respond(
        ~from=2,
        ~block=4,
        [
          item(~event="Hold", ~block=2, moves(true)),
          item(~event="Noise", ~block=3, id(3)),
          item(~event="Read", ~block=4, id(4)),
        ],
      )
      await Scenario.waitUntil(() => proxy.readsHeld() > 0, ~message="block 4 to ask early")
      goOn()
      await indexer->Scenario.waitForProgress(~block=3)
      proxy.letReadsGo()
      await indexer->Scenario.waitForProgress(~block=4)

      t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "4", prices: []}])
    },
  )

  // Memory keeps nothing of an answer that may be older than a row it let go of.
  scenario->Scenario.it(
    "of a row by its id is asked for again, once memory let go of others that changed",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the read is under way while other events are handled.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    ~inMemoryObjectsTarget=1,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      let proxy = proxy()
      await source->respond(~from=1, ~block=1, [item(~event="Price", ~block=1, price(1))])
      await indexer.getBatchWritePromise()
      // After the restart only storage has the rows.
      let indexer = await indexer.restart()

      let goOn = holdEvents()
      proxy.holdReadsById(~table="Token")
      await source->respond(
        ~from=2,
        ~block=60,
        [item(~event="Hold", ~block=2, moves(true))]
        ->Array.concat(
          Array.fromInitializer(~length=57, at => item(~event="Noise", ~block=at + 3, id(at + 3))),
        )
        ->Array.concat([item(~event="ReadById", ~block=60, id(60))]),
      )
      await Scenario.waitUntil(() => proxy.readsHeld() > 0, ~message="block 60 to ask early")
      goOn()
      await Scenario.waitUntilAsync(
        async () => (await indexer.queryChains())->Array.every(chain => chain.progressBlock >= 40),
        ~message="most events before it to be stored",
      )
      proxy.letReadsGo()
      await indexer->Scenario.waitForProgress(~block=60)

      t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "60", prices: [1]}])
    },
  )

  scenario->Scenario.it(
    "from before two reorgs is not what an event finds of a row written between them",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    // Real time: the read is under way while the reorgs are handled.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      let proxy = proxy()
      await source->respond(~from=1, ~block=1, [item(~event="Price", ~block=1, price(1))])
      await indexer.getBatchWritePromise()
      // After the restart only storage has the rows.
      let indexer = await indexer.restart()

      let goOn = holdEvents()
      proxy.holdReadsById(~table="Token")
      await source->respond(
        ~from=2,
        ~block=3,
        [item(~event="Hold", ~block=2, moves(false)), item(~event="ReadById", ~block=3, id(3))],
      )
      await Scenario.waitUntil(() => proxy.readsHeld() > 0, ~message="block 3 to ask early")
      goOn()
      await Scenario.reorgAbove(~indexer, ~source, ~head=3, ~validUpTo=1)
      await source->respond(~from=5, ~block=6, [item(~event="Price", ~block=5, price(2))])
      await indexer->Scenario.waitForProgress(~block=6)
      // Memory lets go of the row, and storage alone has it.
      await Scenario.reorgAbove(~indexer, ~source, ~head=6, ~validUpTo=5)
      proxy.letReadsGo()
      await source->respond(~from=8, ~block=8, [item(~event="ReadById", ~block=8, id(8))])
      await indexer->Scenario.waitForProgress(~block=8)

      t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "8", prices: [2]}])
    },
  )

  [
    (
      "by a filter",
      "Read",
      (proxy: PostgresOutage.t) => proxy.holdFilterReads(~table="Token"),
      Some(1),
    ),
    // Memory, which has room for the row here, doesn't bring it back either.
    ("by its id", "ReadById", proxy => proxy.holdReadsById(~table="Token"), None),
  ]->Array.forEach(((how, event, holdReads, inMemoryObjectsTarget)) =>
    scenario->Scenario.it(
      `doesn't bring back a row a reorg took back, read ${how}`,
      ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
      // Real time: the read is under way while the reorg is handled.
      ~virtualTime=false,
      ~postgresPort=proxyPort,
      ~inMemoryObjectsTarget?,
      async (~t, ~indexer, ~source) => {
        let source = source(1)
        let proxy = proxy()
        await source->respond(~from=1, ~block=1, [item(~event="Price", ~block=1, price(1))])
        await indexer.getBatchWritePromise()
        await source->respond(~from=2, ~block=2, [item(~event="Price", ~block=2, price(2))])
        await indexer.getBatchWritePromise()
        // After the restart only storage has the rows.
        let indexer = await indexer.restart()

        let goOn = holdEvents()
        holdReads(proxy)
        await source->respond(
          ~from=3,
          ~block=4,
          [item(~event="Hold", ~block=3, moves(false)), item(~event, ~block=4, id(4))],
        )
        await Scenario.waitUntil(() => proxy.readsHeld() > 0, ~message="block 4 to ask early")
        let rolledBack = Scenario.reorgAbove(~indexer, ~source, ~head=4, ~validUpTo=1)
        await Scenario.waitUntil(() => indexer.isResolvingReorg(), ~message="the reorg to be found")
        goOn()
        // What the run left behind asks for again after the reorg is held up as well.
        await Scenario.waitUntil(() => !indexer.isResolvingReorg(), ~message="the reorg to be over")
        proxy.letReadsGo()
        await rolledBack
        await source->respond(~from=6, ~block=6, [item(~event, ~block=6, id(6))])
        await indexer->Scenario.waitForProgress(~block=6)

        t.expect((await indexer.query("Seen"): array<seen>)).toEqual([{id: "6", prices: [1]}])
      },
    )
  )
})
