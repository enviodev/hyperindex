open Vitest

// A rollback takes each chain's events counter down at once, but its rows reach
// storage only beside the next batch. A second reorg detected before that write
// gives the counter back, so the second rollback can take it again from the
// state the first one never wrote. Once the batch carrying the first rollback
// is running, the write is on its way: the second rollback's flush lands it,
// and giving the counter back then counts the first rollback's events twice. A
// chain the batch progresses has its counter overwritten by the batch anyway;
// a chain it doesn't keeps the extra events.
let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: reorg-during-rollback-write
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 137
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: "total", count: event.params.value });
});
`,
)

external toUnknown: bigint => unknown = "%identity"

let setCounter = (~block, ~count): MockSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->toUnknown},
}

let methods: array<MockSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// Past `validUpTo` the source reports a different hash than the one stored.
let answerBlockHashes = async (~source: MockSource.t, ~validUpTo) => {
  await Scenario.waitUntil(
    () => source.getBlockHashesCalls->Utils.Array.notEmpty,
    ~message="the reorg depth lookup",
  )
  source.resolveGetBlockHashes(
    source.getBlockHashesCalls
    ->Array.flat
    ->Array.map((blockNumber): BufferPage.observedBlock => {
      blockNumber,
      blockHash: blockNumber <= validUpTo
        ? `0x${blockNumber->Int.toString}`
        : `0x${blockNumber->Int.toString}a`,
      blockTimestamp: blockNumber,
    }),
  )
  source.getBlockHashesCalls->Utils.Array.clearInPlace
}

let eventsProcessedByChain = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_progress_events"))->Array.map(metric => (
    metric.labels->Dict.get("chainId")->Option.getOr(""),
    metric.value,
  ))

describe("A reorg detected while the batch carrying a rollback runs", () => {
  scenario->Scenario.it(
    "doesn't give back the events that batch writes",
    ~sources=[{chain: 1, methods}, {chain: 137, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let chainA = source(1)
      let chainB = source(137)
      chainA.resolveGetHeightOrThrow(300)
      chainB.resolveGetHeightOrThrow(300)
      await chainA.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await chainB.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await chainA.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=150, ~count=1n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await chainB.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=150, ~count=1n), setCounter(~block=280, ~count=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.waitUntilIdle()

      // Rollback 1, on chain 137: blocks above 200 are orphaned, which takes its
      // block-280 event back. Its refetch stays unanswered, so the next batch
      // carries the rollback without progressing chain 137.
      chainB.setAutoHeight(301)
      await chainB.expectItemsQueries([
        {
          fromBlock: 301,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
            prevRangeLastBlock: {blockNumber: 300, blockHash: "0x300a"},
          }),
        },
      ])
      await answerBlockHashes(~source=chainB, ~validUpTo=200)
      await indexer.getRollbackReadyPromise()
      await chainB.expectItemsQueries([{fromBlock: 151, reply: LeavePending}])

      // The batch after it, on chain 1 alone, held in its handler.
      let (handlerGate, releaseHandler) = {
        let release = ref(() => ())
        let gate = Promise.make((resolve, _) => release := resolve)
        (gate, () => release.contents())
      }
      let handlerStarted = ref(false)
      chainA.setAutoHeight(301)
      await chainA.expectItemsQueries([
        {
          fromBlock: 301,
          reply: Respond({
            items: [
              {
                blockNumber: 301,
                logIndex: 0,
                handler: async _ => {
                  handlerStarted := true
                  await handlerGate
                },
              },
            ],
            latestFetchedBlockNumber: 301,
          }),
        },
      ])
      await Scenario.waitUntil(() => handlerStarted.contents, ~message="the batch after rollback 1")

      // Rollback 2, on chain 1, detected while that batch runs: block 301 comes
      // back with a different hash.
      chainA.setAutoHeight(302)
      await indexer.advanceTime(1000)
      await chainA.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 302,
            prevRangeLastBlock: {blockNumber: 301, blockHash: "0x301a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => chainA.getBlockHashesCalls->Utils.Array.notEmpty,
        ~message="the second reorg depth lookup",
      )
      // Chain 137's refetch, answered after the reorg dropped it: the new chain
      // holds nothing past block 200. It asks again after rollback 2.
      await chainB.expectItemsQueries([
        {fromBlock: 151, reply: Respond({items: [], latestFetchedBlockNumber: 301})},
      ])
      releaseHandler()
      await Scenario.driveRollback(~indexer, ~source=chainA, ~validUpTo=300, ~head=302)
      await chainB.expectItemsQueries([
        {fromBlock: 151, reply: Respond({items: [], latestFetchedBlockNumber: 301})},
      ])
      await indexer.waitUntilIdle()

      let live = await eventsProcessedByChain(indexer)
      let resumed = await indexer.restart()
      t.expect({
        "live": live,
        "resumed": await eventsProcessedByChain(resumed),
      }).toEqual({
        // Each chain keeps its block-150 event: chain 1's block-301 one and
        // chain 137's block-280 one were rolled back.
        "live": [("1", "1"), ("137", "1")],
        "resumed": [("1", "1"), ("137", "1")],
      })
    },
  )
})
