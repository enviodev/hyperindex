open Vitest

// Invariants confirmed at function level, driven end to end through the real
// indexer loop and storage: real config.yaml, schema and handler source over a
// scripted source.

// H3: a run enters the reorg threshold, and starts keeping history, once its
// buffer is within `reorgThresholdReadyTolerance` (100 by default) of the
// pre-threshold head, `head - (max_reorg_depth + 1)`
// (`is_ready_to_enter_reorg_threshold`, packages/cli/src/fetching/fetch_state.rs).
// A restart decides it from stored progress against the stored head less
// `max_reorg_depth + 1`, with no tolerance (`is_progress_in_reorg_threshold`,
// packages/cli/src/processing/chain.rs). A run stopped between the two, with
// its stored head more than `tolerance` past its progress, resumes below the
// threshold: it writes batches without history after batches with it, and a
// later rollback restores a key from its history row before that gap.
//
// Two things hide the gap: the restarted run re-enters at once when its stored
// progress is within the tolerance of the stored head, and the first stale
// history prune after the restart (`PruneStaleHistory.res`: `lastPrunedAt`
// starts at 0, so every entity is due) drops a key's pre-gap row when nothing
// came after it. The prune takes at most 5 entities before and 5 after each
// write, so the ten entities ahead of Counter keep it out of the first prune,
// as any schema with more than ten entities does for some of them.
let reorgGapScenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: invariants-e2e-reorg-gap
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 id, uint256 count)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 10
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type AUnwritten0 {
  id: ID!
}
type AUnwritten1 {
  id: ID!
}
type AUnwritten2 {
  id: ID!
}
type AUnwritten3 {
  id: ID!
}
type AUnwritten4 {
  id: ID!
}
type AUnwritten5 {
  id: ID!
}
type AUnwritten6 {
  id: ID!
}
type AUnwritten7 {
  id: ID!
}
type AUnwritten8 {
  id: ID!
}
type AUnwritten9 {
  id: ID!
}
type Counter {
  id: ID!
  count: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: event.params.id.toString(), count: event.params.count });
});
`,
)

type counter = {id: string, count: bigint}

let setCounter = (~id=1n, ~block, ~count: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{
    "id": id->(Utils.magic: bigint => unknown),
    "count": count->(Utils.magic: bigint => unknown),
  },
}

let reorgThreshold = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_reorg_threshold"))->Array.map(metric => metric.value)

let waitForThreshold = (indexer: IndexerRunner.t) =>
  Scenario.waitUntilAsync(
    async () => (await reorgThreshold(indexer))->Array.some(value => value === "1"),
    ~message="the indexer to enter the reorg threshold",
  )

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// counterexample: the restarted run writes block 250 without history between
// history at blocks 210 and 497; rolled back to a checkpoint after block 250,
// counter 1 is restored to its block-210 value 1 instead of its block-250
// value 2, and the refetch from 451 never replays block 250.
describe_skip("H3: history is kept without a break once a chain is in the reorg threshold", () => {
  reorgGapScenario->Scenario.it(
    "A rollback after a restart below the threshold restores the value the chain had at the target",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source1 = source(1)
      // Head 300, max_reorg_depth 10: the pre-threshold head is 289, and the
      // default tolerance of 100 lets the chain enter once its buffer reaches 189.
      await Scenario.resolveInitialHeight(~source=source1, ~head=300)
      await source1.expectItemsQueries([
        {fromBlock: 1, reply: Respond({items: [], latestFetchedBlockNumber: 200})},
      ])
      await waitForThreshold(indexer)

      // In the threshold: written with history. The response reports the head
      // has moved to 500, which the chain's stored source block keeps.
      await source1.expectItemsQueries([
        {
          fromBlock: 201,
          reply: Respond({
            items: [setCounter(~block=210, ~count=1n)],
            latestFetchedBlockNumber: 220,
            knownHeight: 500,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      // Progress 220 against a stored head of 500 is below 500 - 10 - 1, so the
      // restarted run starts outside the threshold, and below 500 - 11 - 100,
      // so it doesn't re-enter at once either: block 250 is written without
      // history.
      let restarted = await indexer.restart()
      await source1.expectItemsQueries([
        {
          fromBlock: 221,
          toBlock: Bounded(489),
          reply: Respond({
            items: [setCounter(~block=250, ~count=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await restarted.getBatchWritePromise()
      // Reaching 389 re-enters the threshold.
      await source1.expectItemsQueries([
        {fromBlock: 301, reply: Respond({items: [], latestFetchedBlockNumber: 395})},
      ])
      await waitForThreshold(restarted)

      // Back in the threshold, one batch with history: another counter's write
      // leaves a checkpoint at block 450, then counter 1 changes at block 497.
      await source1.expectItemsQueries([
        {
          fromBlock: 396,
          reply: Respond({items: [setCounter(~id=2n, ~block=450, ~count=7n)]}),
        },
        {
          fromBlock: 490,
          reply: Respond({
            items: [setCounter(~block=497, ~count=3n)],
            latestFetchedBlockNumber: 500,
          }),
        },
      ])
      await restarted.getBatchWritePromise()
      await restarted.waitUntilIdle()

      // Block 500 comes back with another hash and everything up to 496 holds:
      // the rollback undoes only the block-497 write. A target below block 250
      // would refetch it, so counter 1 ends on its block-250 value either way.
      source1.resolveGetHeightOrThrow(501)
      await source1.expectItemsQueries([
        {
          fromBlock: 501,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 501,
            prevRangeLastBlock: {blockNumber: 500, blockHash: "0x500a"},
          }),
        },
      ])
      await Scenario.driveRollback(
        ~indexer=restarted,
        ~source=source1,
        ~validUpTo=496,
        ~head=501,
        ~refetched=[setCounter(~block=250, ~count=2n), setCounter(~id=2n, ~block=450, ~count=7n)],
      )
      await restarted.waitUntilIdle()

      let counters: array<counter> = await restarted.query("Counter")
      t.expect(
        counters->Array.toSorted((a, b) => String.compare(a.id, b.id)),
        ~message="Rolled back below block 497, counter 1 holds its block-250 value",
      ).toEqual([{id: "1", count: 2n}, {id: "2", count: 7n}])
    },
  )
})
