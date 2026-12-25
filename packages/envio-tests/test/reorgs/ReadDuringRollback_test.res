open Vitest

// A query for events ahead of the one being handled may be under way when a reorg comes,
// and end after the rollback with a row as it was before.
let proxyPort = 18836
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

let scenario = Scenario.make(
  ~configYaml=`
name: read-during-rollback
rollback_on_reorg: true
full_batch_size: 1
contracts:
  - name: Registry
    events:
      - event: Set(uint256 value)
      - event: Hold()
      - event: Copy()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  value: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

const state = { hasAsked: false, release: () => {} };
(globalThis as unknown as { readDuringRollback: typeof state }).readDuringRollback = state;
const released = new Promise<void>((resolve) => (state.release = resolve));

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Counter.set({ id: "original", value: Number(event.params.value) });
});
indexer.onEvent({ contract: "Registry", event: "Hold" }, async () => {
  await released;
});
indexer.onEvent({ contract: "Registry", event: "Copy" }, async ({ context }) => {
  const reading = context.Counter.getOrThrow("original");
  state.hasAsked = true;
  context.Counter.set({ id: "copy", value: (await reading).value });
});
`,
)

let hasAsked: unit => bool = %raw(`() => globalThis.readDuringRollback.hasAsked`)
let release: unit => unit = %raw(`() => globalThis.readDuringRollback.release()`)

let item = (~block, ~params=[], event): ScriptedSource.itemMock => {
  event: `Registry.${event}`,
  blockNumber: block,
  logIndex: 0,
  params: params->Dict.fromArray,
}
let set = (~block, value) =>
  item(~block, ~params=[("value", value->(Utils.magic: bigint => unknown))], "Set")

type counter = {id: string, value: int}

describe("A rollback", () => {
  scenario->Scenario.it(
    "leaves no row a query brings from before it",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    // Real time: the query outlasts the rollback.
    ~virtualTime=false,
    ~postgresPort=proxyPort,
    async (~t, ~indexer, ~source) => {
      let proxy = proxy.contents->Option.getOrThrow
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: [set(~block=50, 1n)]})},
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({items: [set(~block=200, 2n)], latestFetchedBlockNumber: 300}),
        },
      ])
      await indexer.getBatchWritePromise()

      // Only storage has the row now.
      let indexer = await indexer.restart()
      source.resolveGetHeightOrThrow(310)
      proxy.answerAfter(~millis=2_000)
      await source.expectItemsQueries([
        {
          fromBlock: 301,
          reply: Respond({
            items: [item(~block=301, "Hold"), item(~block=302, "Copy")],
            latestFetchedBlockNumber: 310,
          }),
        },
      ])
      await Scenario.waitUntil(hasAsked, ~message="the copy to be made ahead of its turn")
      await Scenario.waitUntil(
        () => proxy.answersHeld() > 0,
        ~message="the database to answer the query for it",
      )
      proxy.answerAfter(~millis=0)

      source.resolveGetHeightOrThrow(311)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 311,
            prevRangeLastBlock: {blockNumber: 310, blockHash: "0x310a"},
          }),
        },
      ])
      await Scenario.waitUntil(() => indexer.isResolvingReorg(), ~message="the reorg to be found")
      release()
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=150,
        ~head=311,
        ~refetched=[item(~block=205, "Copy")],
      )
      await indexer.waitUntilIdle()

      let counters: array<counter> = await indexer.query("Counter")
      t.expect(counters->Array.toSorted((a, b) => String.compare(a.id, b.id))).toEqual([
        {id: "copy", value: 1},
        {id: "original", value: 1},
      ])
    },
  )
})
