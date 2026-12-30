open Vitest

// How many events past the one being handled run ahead: no more than it takes for the
// rows to be there in time, and as many as there are where something else is slow.
let proxyPort = 18835
let proxy = PostgresOutage.serveDuringSuite(~port=proxyPort)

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
      - event: "CallTogether(uint256 row)"
      - event: "CallSlowly(uint256 row)"
      - event: "Count(uint256 row)"
      - event: "CallSeldom(uint256 row)"
      - event: "Hold(uint256 row)"
      - event: "Arrive(uint256 row)"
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

const seen = { furthestAhead: 0, mostCallsOpen: 0, runs: 0, arrivals: 0, order: [] as string[], release: () => {} };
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

// Fifty events in a row need the same, such as the price at their block.
const shared = createEffect(
  { name: "shared", input: S.number, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    // Real time: a request that takes a while.
    await new Promise((resolve) => setTimeout(resolve, 30));
    return input;
  }
);
indexer.onEvent({ contract: "Token", event: "CallTogether" }, async ({ event, context }) => {
  seen.runs++;
  // Handlers that keep JavaScript busy, so that the answers come meanwhile.
  for (const until = performance.now() + 0.05; performance.now() < until; );
  const row = Number(event.params.row);
  const group = Math.floor(row / 50);
  context.Tally.set({ id: String(row), count: 1 + (await context.effect(shared, group)) - group });
});

const sharedSlowly = createEffect(
  { name: "sharedSlowly", input: S.number, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    // Real time: a slow request, for the front to wait long.
    await new Promise((resolve) => setTimeout(resolve, 300));
    return input;
  }
);
indexer.onEvent({ contract: "Token", event: "CallSlowly" }, async ({ event, context }) => {
  const row = Number(event.params.row);
  seen.furthestAhead = Math.max(seen.furthestAhead, row - handled);
  const group = Math.floor(row / 50);
  const count = 1 + (await context.effect(sharedSlowly, group)) - group;
  handled = Math.max(handled, row);
  context.Tally.set({ id: String(row), count });
});

// All of these change the same row.
indexer.onEvent({ contract: "Token", event: "Count" }, async ({ event, context }) => {
  seen.runs++;
  const total = await context.Tally.getOrCreate({ id: "total", count: 0 });
  context.Tally.set({ ...total, count: total.count + 1 });
  // Handlers that take a while, so that many run while an effect does.
  for (const until = performance.now() + 0.05; performance.now() < until; );
  context.Tally.set({ id: String(event.params.row), count: 1 });
});
indexer.onEvent({ contract: "Token", event: "CallSeldom" }, async ({ event, context }) => {
  seen.runs++;
  const row = Number(event.params.row);
  const answer = await context.effect(shared, row);
  const total = await context.Tally.getOrCreate({ id: "total", count: 0 });
  context.Tally.set({ ...total, count: total.count + 1 });
  context.Tally.set({ id: String(row), count: 1 + answer - row });
});

const held = createEffect(
  { name: "held", input: S.number, output: S.number, rateLimit: false, cache: false },
  async ({ input }) => {
    seen.order.push("held");
    await new Promise<void>((resolve) => (seen.release = resolve));
    seen.order.push("released");
    return input;
  }
);
indexer.onEvent({ contract: "Token", event: "Hold" }, async ({ event, context }) => {
  const row = Number(event.params.row);
  context.Tally.set({ id: String(row), count: 1 + (await context.effect(held, row)) - row });
});
indexer.onEvent({ contract: "Token", event: "Arrive" }, async ({ event, context }) => {
  seen.arrivals++;
  if (!seen.order.includes("arrived")) seen.order.push("arrived");
  context.Tally.set({ id: String(event.params.row), count: 1 });
});
`,
)

type seen = {
  furthestAhead: int,
  mostCallsOpen: int,
  runs: int,
  arrivals: int,
  order: array<string>,
  release: unit => unit,
}
let seen: unit => seen = %raw(`() => globalThis.howFarAhead`)

let item = (~event, ~block, ~logIndex=0, ~param, ~value): ScriptedSource.itemMock => {
  event: `Token.${event}`,
  blockNumber: block,
  logIndex,
  params: Dict.fromArray([(param, value->BigInt.fromInt->(Utils.magic: bigint => unknown))]),
}

type tally = {id: string, count: int}

// Creates the rows, restarts, so that only storage has them, and handles the events.
let handle = async (~event, ~eventAt=_ => event, ~events=events, assert_) => {
  let proxy = proxy()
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
          item(~event=eventAt(index), ~block=2, ~logIndex=index, ~param="row", ~value=index)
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

// Where the event at the front waited for a row that its early run had asked for, those after it may
// start 15,000 ahead. The proxy answers soon enough for that not to happen, but reads from ClickHouse
// don't pass through it, and take as long as they take.
let furthestForRows = IndexerRunner.selectedBackend === #clickhouse ? 3 * batchSize : batchSize

describe("Events run ahead of the one being handled", () => {
  Async.it("no further than their rows need", ~timeout=90_000, async t =>
    await handle(
      ~event="Read",
      (counted, {furthestAhead}) =>
        t.expect((
          counted,
          furthestAhead <= furthestForRows ? "near enough" : furthestAhead->Int.toString,
        )).toEqual((events, "near enough")),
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

  Async.it("only where that finds out what isn't asked for yet", ~timeout=90_000, async t =>
    await handle(
      ~event="CallTogether",
      (counted, {runs}) =>
        t.expect((
          counted,
          runs < events * 3 / 2 ? "mostly one run" : `${runs->Int.toString} runs`,
        )).toEqual((events, "mostly one run")),
    )
  )

  Async.it("seldom where they would only have to run again", ~timeout=90_000, async t => {
    let events = 12 * batchSize
    await handle(
      ~event="Count",
      ~eventAt=row => mod(row, 250) === 0 ? "CallSeldom" : "Count",
      ~events,
      (counted, {runs}) =>
        t.expect((
          counted,
          runs < events * 3 / 2 ? "mostly one run" : `${runs->Int.toString} runs`,
        )).toEqual((events, "mostly one run")),
    )
  })

  Async.it("much further where the front keeps waiting", ~timeout=90_000, async t =>
    await handle(
      ~event="CallSlowly",
      ~events=12 * batchSize,
      (counted, {furthestAhead}) =>
        t.expect((
          counted,
          furthestAhead > 6 * batchSize ? "over six batches" : furthestAhead->Int.toString,
        )).toEqual((12 * batchSize, "over six batches")),
    )
  )

  Async.it("as soon as they arrive, while the batch before them waits", ~timeout=60_000, async t =>
    await scenario->Scenario.run(
      ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
      async (~indexer, ~source) => {
        let source = source(1)
        source.resolveGetHeightOrThrow(3)
        let respond = async (~event, ~block) =>
          await source.expectItemsQueries([
            {
              fromBlock: block,
              reply: Respond({
                items: [item(~event, ~block, ~param="row", ~value=block)],
                latestFetchedBlockNumber: block,
              }),
            },
          ])
        await respond(~event="Hold", ~block=1)
        let waitForOrder = async name =>
          await Scenario.waitUntil(
            () => seen().order->Array.includes(name),
            ~message=`the handlers to get to "${name}"`,
            ~timeoutMs=10_000.,
          )
        await waitForOrder("held")
        await respond(~event="Arrive", ~block=2)
        await waitForOrder("arrived")
        seen().release()
        await respond(~event="Arrive", ~block=3)
        await indexer.getBatchWritePromise()
        t.expect(seen().order).toEqual(["held", "arrived", "released"])
      },
    )
  )

  // Nothing else happens meanwhile that would have Rust plan on.
  Async.it(
    "further at once where the front waits and none lacks anything",
    ~timeout=60_000,
    async t =>
      await scenario->Scenario.run(
        ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
        async (~indexer, ~source) => {
          let source = source(1)
          let count = 14_000
          source.resolveGetHeightOrThrow(2)
          await source.expectItemsQueries([
            {
              fromBlock: 1,
              reply: Respond({
                items: [item(~event="Hold", ~block=1, ~param="row", ~value=0)]->Array.concat(
                  Array.fromInitializer(
                    ~length=count,
                    index =>
                      item(
                        ~event="Arrive",
                        ~block=2,
                        ~logIndex=index,
                        ~param="row",
                        ~value=index + 1,
                      ),
                  ),
                ),
                latestFetchedBlockNumber: 2,
              }),
            },
          ])
          let before = seen().arrivals
          await indexer.advanceTime(0)
          let whileHeld = seen().arrivals - before
          seen().release()
          await Scenario.waitUntilAsync(
            async () =>
              (await indexer.queryChains())->Array.every(chain => chain.progressBlock === 2),
            ~message="the events to be stored",
          )
          t.expect(whileHeld).toEqual(count)
        },
      ),
  )
})
