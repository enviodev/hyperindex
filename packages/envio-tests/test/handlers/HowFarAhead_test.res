open Vitest

// How many events past the one being handled run ahead: no more than it takes for the
// rows to be there in time, and as many as there are where something else is slow.
let proxyPort = 18835
let proxy = ref(None)
Async.beforeAll(async () =>
  proxy := Some(await PostgresOutage.start(~port=proxyPort, ~upstreamPort=TestEnv.read().pgPort))
)
Async.afterAll(async () =>
  switch proxy.contents {
  | Some(proxy) => await proxy.close()
  | None => ()
  }
)

// JavaScript holds those of the running batch and of the two after it.
let batchSize = 5_000
let events = 3 * batchSize

let scenario = Scenario.make(
  ~configYaml=`
name: how-far-ahead
full_batch_size: ${batchSize->Int.toString}
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: "Seed(uint256 rows)"
      - event: "Read(uint256 row)"
      - event: "Call(uint256 row)"
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Tally {
  id: ID!
  count: Int!
}
`,
  ~handlers=`
import { indexer, createEffect, S } from "envio";

const seen = { furthestAhead: 0, mostCallsOpen: 0 };
(globalThis as unknown as { howFarAhead: typeof seen }).howFarAhead = seen;

indexer.onEvent({ contract: "Token", event: "Seed" }, async ({ event, context }) => {
  for (let row = 0; row < Number(event.params.rows); row++) {
    context.Tally.set({ id: String(row), count: 0 });
  }
});

let handled = -1;
indexer.onEvent({ contract: "Token", event: "Read" }, async ({ event, context }) => {
  const row = Number(event.params.row);
  seen.furthestAhead = Math.max(seen.furthestAhead, row - handled);
  const tally = await context.Tally.getOrThrow(String(row));
  // The runs that show how far a handler has to go get here before their turn too, all
  // of them close to the front.
  handled = Math.max(handled, row);
  context.Tally.set({ ...tally, count: tally.count + 1 });
});

let callsOpen = 0;
const slow = createEffect(
  { name: "slow", input: S.number, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    seen.mostCallsOpen = Math.max(seen.mostCallsOpen, ++callsOpen);
    // Real time: a slow request, for the front to wait long enough. On a busy machine that is
    // as long as more calls start.
    for (let before = 0; before < seen.mostCallsOpen; ) {
      before = seen.mostCallsOpen;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    callsOpen--;
    return input;
  }
);
indexer.onEvent({ contract: "Token", event: "Call" }, async ({ event, context }) => {
  const row = Number(event.params.row);
  context.Tally.set({ id: String(row), count: 1 + (await context.effect(slow, row)) - row });
});
`,
)

type seen = {furthestAhead: int, mostCallsOpen: int}
let seen: unit => seen = %raw(`() => globalThis.howFarAhead`)

let item = (~event, ~block, ~logIndex=0, ~param, ~value): ScriptedSource.itemMock => {
  event: `Token.${event}`,
  blockNumber: block,
  logIndex,
  params: Dict.fromArray([(param, value->BigInt.fromInt->(Utils.magic: bigint => unknown))]),
}

type tally = {id: string, count: int}

// Creates the rows, restarts, for only storage to have them, and handles the events.
let handle = async (~event, assert_) => {
  let proxy = proxy.contents->Option.getOrThrow
  await scenario->Scenario.run(
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    // Real time: the front waits for a database or an effect that takes a while.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    async (~indexer, ~source) => {
      let source = source(1)
      let respond = async (~block, items) => {
        source.resolveGetHeightOrThrow(block)
        await source.expectItemsQueries([
          {fromBlock: block, reply: Respond({items, latestFetchedBlockNumber: block})},
        ])
      }
      await respond(~block=1, [item(~event="Seed", ~block=1, ~param="rows", ~value=events)])
      await indexer.getBatchWritePromise()
      let indexer = await indexer.restart()
      proxy.answerAfter(~millis=30)
      await respond(
        ~block=2,
        Array.fromInitializer(~length=events, index =>
          item(~event, ~block=2, ~logIndex=index, ~param="row", ~value=index)
        ),
      )
      await Scenario.waitUntilAsync(
        async () => (await indexer.queryChains())->Array.every(chain => chain.progressBlock === 2),
        ~message="the events to be stored",
        ~timeoutMs=60_000.,
      )
      proxy.answerAfter(~millis=0)
      let tallies: array<tally> = await indexer.query("Tally")
      assert_(tallies->Array.filter(({count}) => count === 1)->Array.length, seen())
    },
  )
}

describe("Events run ahead of the one being handled", () => {
  Async.it("no further than their rows need", ~timeout=90_000, async t =>
    await handle(
      ~event="Read",
      (counted, {furthestAhead}) =>
        t.expect((
          counted,
          furthestAhead <= batchSize ? "one batch" : furthestAhead->Int.toString,
        )).toEqual((events, "one batch")),
    )
  )

  Async.it(
    "as far as there are any while the front waits for a slow effect",
    ~timeout=90_000,
    async t =>
      await handle(
        ~event="Call",
        (counted, {mostCallsOpen}) =>
          t.expect((
            counted,
            mostCallsOpen > 14 * batchSize / 5 ? "all" : mostCallsOpen->Int.toString,
          )).toEqual((events, "all")),
      ),
  )
})
