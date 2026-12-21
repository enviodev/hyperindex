open Vitest

// A rollback reads storage only once the write before it has ended, prune
// included: a prune still deleting history rows would race the rollback's
// reads of them.
let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: rollback-after-prune
rollback_on_reorg: true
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
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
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

let setCounter = (~block, ~count): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->toUnknown},
}

let makeGate = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

// Installed by `interceptStorage`, an argument to the test rather than part of its
// body, so the handles live out here where both reach them.
let isPruneHeld = ref(false)
let rollbackReadsWhilePruneHeld = ref(0)
let (pruneGate, releasePrune) = makeGate()

describe("A rollback after a write that prunes", () => {
  scenario->Scenario.it(
    "reads storage only once the prune has ended",
    ~unsupported=Scenario.noClickHouse("prunes history only in Postgres"),
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~interceptStorage=call =>
      switch call {
      | {operation: "pruneHistory", phase: #start} if !isPruneHeld.contents =>
        isPruneHeld := true
        pruneGate
      | {operation: "getRollbackTargetCheckpoint" | "getRollbackProgressDiff", phase: #start} =>
        if isPruneHeld.contents {
          rollbackReadsWhilePruneHeld := rollbackReadsWhilePruneHeld.contents + 1
        }
        Promise.resolve()
      | _ => Promise.resolve()
      },
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      // Below the threshold, so no rollback reaches it.
      await Scenario.resolveInitialHeight(~source, ~head=300)
      await source.expectItemsQueries([
        {
          fromBlock: 1,
          toBlock: Bounded(100),
          reply: Respond({items: [setCounter(~block=50, ~count=1n)]}),
        },
      ])
      await indexer.getBatchWritePromise()

      // The first write keeping history prunes `Counter`, never pruned before.
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=150, ~count=2n)],
            latestFetchedBlockNumber: 250,
          }),
        },
      ])
      await Scenario.waitUntil(() => isPruneHeld.contents, ~message="the prune to start")

      await source.expectItemsQueries([
        {
          fromBlock: 251,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 260,
            prevRangeLastBlock: {blockNumber: 250, blockHash: "0x250a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source.getBlockHashesCalls->Utils.Array.notEmpty,
        ~message="the reorg depth lookup",
      )
      source.resolveGetBlockHashes(
        source.getBlockHashesCalls
        ->Array.flat
        ->Array.map((blockNumber): ScriptedSource.blockData => {
          blockNumber,
          blockHash: blockNumber <= 200
            ? `0x${blockNumber->Int.toString}`
            : `0x${blockNumber->Int.toString}a`,
          blockTimestamp: blockNumber,
        }),
      )
      await indexer.advanceTime(0)
      let readsWhileHeld = rollbackReadsWhilePruneHeld.contents
      isPruneHeld := false
      releasePrune()
      await indexer.getRollbackReadyPromise()

      t.expect(readsWhileHeld).toBe(0)
    },
  )
})
