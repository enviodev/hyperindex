open Vitest

// A schema with no cross-chain entity means a reorg on one chain can never have
// changed a row another chain owns. The rollback then stays isolated to the
// reorg chain: every sibling keeps its progress, entities, history and
// checkpoints, and is never asked to re-index a block it already processed.

type counter = {
  id: string,
  count: bigint,
  @as("chainId") chainId: int,
}
type total = {id: string, count: bigint}

let perChainHandlers = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: "total", count: event.params.count });
});
`

let crossChainHandlers = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: "total", count: event.params.count });
  context.Total.set({ id: "total", count: event.params.count });
});
`

let chainYaml = chainId =>
  `
  - id: ${chainId->Int.toString}
    rpc:
      url: https://rpc${chainId->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let makeConfigYaml = (~name, ~extra="") =>
  `
name: ${name}
rollback_on_reorg: true
disable_default_cross_chain: true${extra}
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100)}${chainYaml(1337)}
`

let perChainSchema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let scenario = Scenario.make(
  ~schema=perChainSchema,
  ~handlers=perChainHandlers,
  ~configYaml=makeConfigYaml(~name="isolated-rollback"),
)

// A single chain with no cross-chain entity is a per-chain sequence too: nothing
// about the mode needs a sibling, and the chain-id column every per-chain entity
// carries is what its bounds join against.
let singleChainScenario = Scenario.make(
  ~schema=perChainSchema,
  ~handlers=perChainHandlers,
  ~configYaml=`
name: single-chain-per-chain
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 count)
chains:${chainYaml(100)}
`,
)

// One cross-chain entity is enough to couple the chains: a value chain 1337
// wrote can be what chain 100 read and overwrote, so its reorg has to take
// every chain back with it.
let crossChainScenario = Scenario.make(
  ~schema=perChainSchema ++ `
type Total @crossChain {
  id: ID!
  count: BigInt!
}
`,
  ~handlers=crossChainHandlers,
  ~configYaml=makeConfigYaml(~name="isolated-rollback-cross-chain"),
)

// ClickHouse is append-only: an isolated rollback reaches it as the diff rows the
// next batch carries, and its current-state view has to resolve to the rows the
// rollback restored.
let clickHouseScenario = Scenario.make(
  ~schema=perChainSchema,
  ~handlers=perChainHandlers,
  ~configYaml=makeConfigYaml(~name="isolated-rollback-clickhouse"),
  ~unsupported=[{backend: #postgres, reason: "asserts against a ClickHouse server"}],
)

let fullHistoryScenario = Scenario.make(
  ~schema=perChainSchema,
  ~handlers=perChainHandlers,
  ~configYaml=makeConfigYaml(
    ~name="isolated-rollback-full-history",
    ~extra="\nsave_full_history: true",
  ),
)

// A per-chain entity's chain column is named `chain_id` under snake_case, the
// same name the per-chain bounds relation gives its own, so the rollback
// queries have to keep the two apart.
let snakeCaseScenario = Scenario.make(
  ~schema=perChainSchema,
  ~handlers=perChainHandlers,
  ~configYaml=makeConfigYaml(
    ~name="isolated-rollback-snake-case",
    ~extra="\nstorage:\n  postgres:\n    column_name_format: snake_case",
  ),
)

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

external toUnknown: bigint => unknown = "%identity"

let transfer = (~block, ~count: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"count": count->toUnknown},
}

// Per-chain metrics come back in no particular order, so every read is sorted
// by the chain label the assertions are written in.
let metricByChain = async (indexer: IndexerRunner.t, name) => {
  let metrics = await indexer.metric(name)
  metrics->Array.toSorted((a: IndexerRunner.metric, b) =>
    String.compare(
      a.labels->Dict.get("chainId")->Option.getOr(""),
      b.labels->Dict.get("chainId")->Option.getOr(""),
    )
  )
}

let progressByChain = indexer => indexer->metricByChain("envio_progress_block")
let eventsByChain = indexer => indexer->metricByChain("envio_progress_events")

// A read has no order of its own, and each store hands rows back in a different
// one.
let counters = async (indexer: IndexerRunner.t): array<counter> =>
  (await indexer.query("Counter"))->Array.toSorted((a: counter, b) =>
    Int.compare(a.chainId, b.chainId)
  )
let counterHistory = (indexer: IndexerRunner.t): promise<array<HistoryRow.t<counter>>> =>
  indexer.queryHistory("Counter")

// Brings both chains into the reorg threshold and up to block 102, with chain
// 1337 writing block 102 first, so chain 100's block-102 checkpoint carries a
// higher id than the chain-1337 rows a reorg on 1337 has to delete.
let driveBothChainsToBlock102 = async (
  ~indexer: IndexerRunner.t,
  ~source100: ScriptedSource.t,
  ~source1337: ScriptedSource.t,
  // Otherwise both chains report the same hash for every block number.
  ~chain1337Block102Hash=?,
) => {
  let _ = await Promise.all2((
    Scenario.enterReorgThreshold(~indexer, ~source=source100),
    Scenario.enterReorgThreshold(~indexer, ~source=source1337),
  ))

  // Chain 100 leads (the progress tie breaks by ascending chain id), so its
  // post-threshold query is the one holding the fetch budget.
  await source100.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: [transfer(~block=101, ~count=100n)], latestFetchedBlockNumber: 101}),
    },
  ])
  await source1337.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: [transfer(~block=101, ~count=1337n)], latestFetchedBlockNumber: 101}),
    },
  ])
  await indexer.getBatchWritePromise()

  await source1337.expectItemsQueries([
    {
      fromBlock: 102,
      reply: Respond({
        items: [transfer(~block=102, ~count=13372n)],
        latestFetchedBlockNumber: 102,
        latestFetchedBlockHash: ?chain1337Block102Hash,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  await source100.expectItemsQueries([
    {
      fromBlock: 102,
      reply: Respond({items: [transfer(~block=102, ~count=1002n)], latestFetchedBlockNumber: 102}),
    },
  ])
  await indexer.getBatchWritePromise()
}

// Shows `source` a reorg at `atBlock`: the range above it comes back reporting a
// different hash. Returns once the depth search has started. With
// `chunksAbove`, the chunks above the reorged one are still in flight when the
// reorg voids them.
let findReorgAt = async (~source: ScriptedSource.t, ~atBlock, ~chunksAbove) => {
  let reorgsBefore = source.reorgCallCount()
  let reorg: ScriptedSource.expectedItemsQuery = {
    coversBlock: atBlock + 1,
    reply: Respond({
      items: [],
      prevRangeLastBlock: {blockNumber: atBlock, blockHash: `0x${atBlock->Int.toString}a`},
    }),
  }
  await source.expectItemsQueries(
    chunksAbove ? [reorg, {partitionId: "0", reply: LeavePending}] : [reorg],
  )
  // The depth search drops the source's orphaned-chain state before it reads
  // any hash, so this is the one point both shapes of the search pass through,
  // and the only thing separating "the rollback hasn't started" from "there is
  // no rollback" for a search that never asks for a hash at all.
  await Scenario.waitUntil(
    () => source.reorgCallCount() > reorgsBefore,
    ~message="the reorg to be detected and the rollback's depth search to start",
  )
}

// Answers the depth search, which re-fetches `scanned`: the blocks the chain
// still has hashes for. A block listed as `#valid` answers with the hash
// already stored and `#orphaned` with a different one, so the rollback targets
// the highest valid block among them.
let answerDepthSearch = (~source: ScriptedSource.t, ~scanned) =>
  source.expectBlockHashLookup({
    blockNumbers: scanned->Array.map(((blockNumber, _)) => blockNumber),
    reply: scanned->Array.map(((blockNumber, fate)): ScriptedSource.blockData => {
      blockNumber,
      blockHash: switch fate {
      | #valid => `0x${blockNumber->Int.toString}`
      | #orphaned => `0x${blockNumber->Int.toString}a`
      },
      blockTimestamp: blockNumber,
    }),
  })

// Reorgs `source` at `atBlock` and drives its rollback to the end.
//
// A rollback that reaches `sibling` resets its in-flight queries, so those are
// voided in the mock first. Otherwise its pre-rollback queries stay pending
// there and the ones it re-issues can't be told apart from them. An isolated
// rollback leaves the sibling indexing, and passes no `sibling` to void.
let reorgAt = async (
  ~indexer: IndexerRunner.t,
  ~source: ScriptedSource.t,
  ~sibling: option<ScriptedSource.t>=?,
  ~atBlock,
  ~scanned: array<(int, [#valid | #orphaned])>=[],
  ~chunksAbove=true,
) => {
  sibling->Option.forEach(sibling => sibling.dropPendingCalls())
  await findReorgAt(~source, ~atBlock, ~chunksAbove)

  // With nothing left hashed inside the threshold the search skips the lookup
  // and falls straight back to the threshold's lower edge, so an empty
  // `scanned` waits for no call.
  if scanned->Array.length > 0 {
    await answerDepthSearch(~source, ~scanned)
  }
  await indexer.getRollbackReadyPromise()
}

let reorgAtBlock102 = (~indexer, ~source, ~sibling=?) =>
  reorgAt(~indexer, ~source, ~sibling?, ~atBlock=102, ~scanned=[(101, #valid)])

// The rollback diff only reaches the database with the next batch, so the reorg
// chain re-delivers block 102 to flush it.
let reindexBlock102 = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t, ~count) => {
  await source.expectItemsQueries([
    {
      coversBlock: 102,
      reply: Respond({items: [transfer(~block=102, ~count)], latestFetchedBlockNumber: 102}),
    },
  ])
  await indexer.getBatchWritePromise()
}

// A chain fans the range it re-fetches out into chunks, issued over several
// ticks, lowest first. Where it picks back up is the lowest block it asks for.
let firstBlockAskedFor = async (source: ScriptedSource.t) => {
  await source.expectItemsQueries([{partitionId: "0", reply: LeavePending}])
  source.pendingItemsQueries
  ->Array.map(query => query.fromBlock)
  ->Array.toSorted(Int.compare)
  ->Array.get(0)
}

// Chain 1337's only event sits far above the pre-threshold boundary, with chain
// 100 left just ahead of it so the fetch budget still comes back to 1337. Chain
// 1337 has no checkpoint at or below the block a reorg deeper than that event
// takes it back to, so the rollback finds no checkpoint to target and falls
// back to the fork block itself.
let driveToDistantChain1337 = async (
  ~indexer: IndexerRunner.t,
  ~source100: ScriptedSource.t,
  ~source1337: ScriptedSource.t,
) => {
  let _ = await Promise.all2((
    Scenario.enterReorgThreshold(~indexer, ~source=source100),
    Scenario.enterReorgThreshold(~indexer, ~source=source1337),
  ))

  await source100.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: [transfer(~block=101, ~count=100n)], latestFetchedBlockNumber: 101}),
    },
  ])
  await source1337.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({
        items: [transfer(~block=150, ~count=1337n)],
        latestFetchedBlockNumber: 150,
      }),
    },
  ])
  await indexer.getBatchWritePromise()

  await source100.expectItemsQueries([
    {
      fromBlock: 102,
      reply: Respond({
        items: [transfer(~block=102, ~count=1002n)],
        latestFetchedBlockNumber: 151,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
}

// Like `driveToDistantChain1337`, but chain 1337 also hashes block 101, the
// reorg window's first block, so a rollback can target it and leave chain 100's
// own block 101 in place for a later reorg to contradict.
let driveToDistantChain1337HashingBlock101 = async (
  ~indexer: IndexerRunner.t,
  ~source100: ScriptedSource.t,
  ~source1337: ScriptedSource.t,
) => {
  let _ = await Promise.all2((
    Scenario.enterReorgThreshold(~indexer, ~source=source100),
    Scenario.enterReorgThreshold(~indexer, ~source=source1337),
  ))

  await source100.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: [transfer(~block=101, ~count=100n)], latestFetchedBlockNumber: 101}),
    },
  ])
  await source1337.expectItemsQueries([
    {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 101})},
  ])
  await indexer.getBatchWritePromise()

  // First, so its checkpoint sits below chain 100's.
  await source1337.expectItemsQueries([
    {
      fromBlock: 102,
      reply: Respond({
        items: [transfer(~block=150, ~count=1337n)],
        latestFetchedBlockNumber: 150,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  await source100.expectItemsQueries([
    {
      fromBlock: 102,
      reply: Respond({
        items: [transfer(~block=102, ~count=1002n)],
        latestFetchedBlockNumber: 151,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
}

let checkpoint = (~id, ~chain, ~block, ~events): InternalTable.Checkpoints.t => {
  id,
  chainId: chain->ChainId.fromInt,
  blockNumber: block,
  blockHash: Js.Null.Value(ScriptedSource.evmBlockHash(`0x0${block->Int.toString}`)),
  eventsProcessed: events,
}

let counterSet = (~checkpointId, ~chain, ~count): HistoryRow.t<counter> => Set({
  checkpointId,
  entityId: "total"->EntityId.unsafeOfString,
  entity: {id: "total", count, chainId: chain},
})

let progress = (~chain100, ~chain1337): array<IndexerRunner.metric> => [
  {value: chain100, labels: dict{"chainId": "100"}},
  {value: chain1337, labels: dict{"chainId": "1337"}},
]

describe("Isolated multichain rollback", () => {
  snakeCaseScenario->Scenario.it(
    "Rolls back a per-chain entity whose chain column is named chain_id",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    ~onError=errHandler => errHandler->ErrorHandling.toExn->throw,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      t.expect(
        (await progressByChain(indexer), await eventsByChain(indexer)),
        ~message="Chain 1337 rolled back and re-indexed block 102",
      ).toEqual((
        progress(~chain100="102", ~chain1337="102"),
        progress(~chain100="2", ~chain1337="2"),
      ))
    },
  )

  // Nothing is pruned here, so the whole of both sequences is visible: chain
  // 1337 writes its block 102 before chain 100 writes its own, and neither
  // chain's ids notice.
  fullHistoryScenario->Scenario.it(
    "Counts each chain's checkpoints off from one, in its own block order, while the writes interleave",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      let checkpoints = await indexer.queryCheckpoints()
      let byChain = chain =>
        checkpoints->Array.filterMap(
          ({id, chainId, blockNumber}) =>
            chainId->ChainId.toInt === chain ? Some((id, blockNumber)) : None,
        )

      t.expect(
        (byChain(100), byChain(1337)),
        ~message="Each chain's ids are 1, 2 against its own ascending blocks",
      ).toEqual(([(1n, 101), (2n, 102)], [(1n, 101), (2n, 102)]))
    },
  )

  // A resume checks each chain's blocks against the hashes that chain stored.
  // Two chains share block numbers, not hashes, so a chain compared against its
  // sibling's hashes reports a reorg that never happened.
  scenario->Scenario.it(
    "Resumes each chain against its own stored block hashes",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(
        ~indexer,
        ~source100,
        ~source1337,
        ~chain1337Block102Hash="0x102b",
      )

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      await source1337.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=13373n)],
            latestFetchedBlockNumber: 103,
            prevRangeLastBlock: {blockNumber: 102, blockHash: "0x102b"},
          }),
        },
      ])
      await restarted.getBatchWritePromise()
      await source100.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=1003n)],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await restarted.getBatchWritePromise()

      t.expect(
        (
          await counters(restarted),
          await progressByChain(restarted),
          source100.reorgCallCount(),
          source1337.reorgCallCount(),
        ),
        ~message="Both chains index block 103 with no reorg",
      ).toEqual((
        [{id: "total", count: 1003n, chainId: 100}, {id: "total", count: 13373n, chainId: 1337}],
        progress(~chain100="103", ~chain1337="103"),
        0,
        0,
      ))
    },
  )

  // The hashes a chain scanned before a restart are its only record of the
  // blocks it indexed, so a reorg the restart slept through still shows up.
  scenario->Scenario.it(
    "Rolls back a reorg that happened while the indexer was stopped",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()
      await reorgAt(
        ~indexer=restarted,
        ~source=source1337,
        ~atBlock=102,
        ~scanned=[(101, #valid)],
        ~chunksAbove=false,
      )
      await reindexBlock102(~indexer=restarted, ~source=source1337, ~count=999n)

      t.expect(
        (await counters(restarted), await progressByChain(restarted)),
        ~message="Chain 1337 re-indexes block 102 from the new chain",
      ).toEqual((
        [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        progress(~chain100="102", ~chain1337="102"),
      ))
    },
  )

  // Finding how deep a reorg goes takes as long as the chain's source does.
  scenario->Scenario.it(
    "Keeps indexing a sibling while the reorg chain's rollback is resolved",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await findReorgAt(~source=source1337, ~atBlock=102, ~chunksAbove=true)

      // Its query was in flight when the reorg was found.
      await source100.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=1003n)],
            latestFetchedBlockNumber: 103,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()
      let whileResolving = (
        indexer.isResolvingReorg(),
        await counters(indexer),
        await progressByChain(indexer),
      )

      await answerDepthSearch(~source=source1337, ~scanned=[(101, #valid)])
      await indexer.getRollbackReadyPromise()
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      t.expect((
        whileResolving,
        (await counters(indexer), await progressByChain(indexer), await eventsByChain(indexer)),
      )).toEqual((
        (
          true,
          [{id: "total", count: 1003n, chainId: 100}, {id: "total", count: 13372n, chainId: 1337}],
          progress(~chain100="103", ~chain1337="102"),
        ),
        (
          [{id: "total", count: 1003n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
          progress(~chain100="103", ~chain1337="102"),
          progress(~chain100="3", ~chain1337="2"),
        ),
      ))
    },
  )

  scenario->Scenario.it(
    "Rolls back two chains whose reorgs are found at the same time",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await findReorgAt(~source=source1337, ~atBlock=102, ~chunksAbove=true)
      await findReorgAt(~source=source100, ~atBlock=102, ~chunksAbove=true)
      await answerDepthSearch(~source=source100, ~scanned=[(101, #valid)])
      await answerDepthSearch(~source=source1337, ~scanned=[(101, #valid)])
      await indexer.getRollbackReadyPromise()
      await reindexBlock102(~indexer, ~source=source100, ~count=888n)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      t.expect((
        await counters(indexer),
        await progressByChain(indexer),
        await eventsByChain(indexer),
      )).toEqual((
        [{id: "total", count: 888n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        progress(~chain100="102", ~chain1337="102"),
        progress(~chain100="2", ~chain1337="2"),
      ))
    },
  )

  // A resume reads a frontier per chain, so each chain picks its own sequence
  // back up. One shared counter seeded from the highest id anywhere would have
  // both chains carry on from the same number.
  fullHistoryScenario->Scenario.it(
    "Resumes each chain's sequence from that chain's own highest checkpoint",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      await source1337.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=13373n)],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await restarted.getBatchWritePromise()
      await source100.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=1003n)],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await restarted.getBatchWritePromise()

      let checkpoints = await restarted.queryCheckpoints()
      let byChain = chain =>
        checkpoints->Array.filterMap(
          ({id, chainId, blockNumber}) =>
            chainId->ChainId.toInt === chain ? Some((id, blockNumber)) : None,
        )

      t.expect(
        (byChain(100), byChain(1337)),
        ~message="Both chains carry on at 3, each from its own highest id rather than the run's",
      ).toEqual(([(1n, 101), (2n, 102), (3n, 103)], [(1n, 101), (2n, 102), (3n, 103)]))
    },
  )

  scenario->Scenario.it(
    "Rolls back the reorg chain alone and leaves its sibling untouched",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      t.expect(
        await Promise.all4((
          indexer.queryCheckpoints(),
          counters(indexer),
          counterHistory(indexer),
          progressByChain(indexer),
        )),
        ~message="Both chains reached block 102, each counting off its own checkpoint ids",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=1n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=2n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=2n, ~chain=1337, ~block=102, ~events=1),
        ],
        [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 13372n, chainId: 1337}],
        [
          counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
          counterSet(~checkpointId=1n, ~chain=1337, ~count=1337n),
          counterSet(~checkpointId=2n, ~chain=100, ~count=1002n),
          counterSet(~checkpointId=2n, ~chain=1337, ~count=13372n),
        ],
        progress(~chain100="102", ~chain1337="102"),
      ))

      await reorgAtBlock102(~indexer, ~source=source1337)

      t.expect(
        (
          await progressByChain(indexer),
          // The lowest block chain 100 is asked for: it kept block 102, so it
          // never goes back below 103.
          await firstBlockAskedFor(source100),
        ),
        ~message="Only chain 1337 lost progress",
      ).toEqual((progress(~chain100="102", ~chain1337="101"), Some(103)))

      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      t.expect(
        await Promise.all3((
          indexer.queryCheckpoints(),
          counters(indexer),
          progressByChain(indexer),
        )),
        // Chain 1337 skips id 3: the rollback diff claimed it, and the diff
        // rows live in the entity table alone. Chain 100 never gave up its 2.
        ~message="Chain 1337 re-indexed above chain 100's untouched rows",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=1n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=2n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=4n, ~chain=1337, ~block=102, ~events=1),
        ],
        [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        progress(~chain100="102", ~chain1337="102"),
      ))
      await indexer.usePostgresSql(
        async _ =>
          t.expect(
            await counterHistory(indexer),
            ~message="Chain 1337's history re-indexed above chain 100's untouched rows",
          ).toEqual([
            counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
            counterSet(~checkpointId=1n, ~chain=1337, ~count=1337n),
            counterSet(~checkpointId=2n, ~chain=100, ~count=1002n),
            counterSet(~checkpointId=4n, ~chain=1337, ~count=999n),
          ]),
      )
    },
  )
  crossChainScenario->Scenario.it(
    "Falls back to a global rollback when one entity is cross-chain",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337, ~sibling=source100)

      // Chain 100 has to give back block 102 as well: its own write to `Total`
      // sat on top of the chain-1337 write the reorg took away.
      t.expect(
        (
          await progressByChain(indexer),
          source100.pendingItemsQueries->Array.some(query => query.fromBlock === 102),
        ),
        ~message="Both chains lost block 102",
      ).toEqual((progress(~chain100="101", ~chain1337="101"), true))

      await source100.expectItemsQueries([
        {
          coversBlock: 102,
          reply: Respond({
            items: [transfer(~block=102, ~count=1002n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source1337.expectItemsQueries([
        {
          coversBlock: 102,
          reply: Respond({
            items: [transfer(~block=102, ~count=999n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      t.expect(
        await Promise.all3((
          indexer.queryCheckpoints(),
          counters(indexer),
          (indexer.query("Total"): promise<array<total>>),
        )),
        ~message="Every checkpoint above the target went, on both chains",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=2n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=7n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=8n, ~chain=1337, ~block=102, ~events=1),
        ],
        [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        [{id: "total", count: 999n}],
      ))
    },
  )
  // The second rollback's target sits below checkpoints the first one's chain
  // has since re-indexed. Deleting by checkpoint id alone would take those with
  // it; only the reorg chain's rows may go.
  scenario->Scenario.it(
    "Keeps a sibling's re-indexed rows when a later reorg targets a lower checkpoint",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      await reorgAtBlock102(~indexer, ~source=source100)
      await reindexBlock102(~indexer, ~source=source100, ~count=1003n)

      t.expect(
        await Promise.all3((
          indexer.queryCheckpoints(),
          counters(indexer),
          progressByChain(indexer),
        )),
        ~message="Chain 1337's re-indexed rows outlived chain 100's rollback to a lower checkpoint",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=1n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=4n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=4n, ~chain=1337, ~block=102, ~events=1),
        ],
        [{id: "total", count: 1003n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        progress(~chain100="102", ~chain1337="102"),
      ))
      await indexer.usePostgresSql(
        async _ =>
          t.expect(
            await counterHistory(indexer),
            ~message="Chain 1337's re-indexed history outlived chain 100's rollback to a lower checkpoint",
          ).toEqual([
            counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
            counterSet(~checkpointId=1n, ~chain=1337, ~count=1337n),
            counterSet(~checkpointId=4n, ~chain=100, ~count=1003n),
            counterSet(~checkpointId=4n, ~chain=1337, ~count=999n),
          ]),
      )
    },
  )
  // Two isolated rollbacks superseding each other keep a floor per chain, so
  // neither chain is dragged below the checkpoint its own reorg targeted. The
  // merge is a pointwise minimum, which can't lose the earlier floor.
  scenario->Scenario.it(
    "Keeps each chain at its own floor when a second reorg lands before the first is written",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      // No batch progresses in between, so the first diff is still unwritten
      // when the second reorg computes its own.
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reorgAtBlock102(~indexer, ~source=source100)

      t.expect(
        (await progressByChain(indexer), await eventsByChain(indexer)),
        ~message="Each chain went back to its own fork block, keeping the block it still owns",
      ).toEqual((
        progress(~chain100="101", ~chain1337="101"),
        progress(~chain100="1", ~chain1337="1"),
      ))

      await reindexBlock102(~indexer, ~source=source100, ~count=1003n)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      t.expect(
        (await indexer.queryCheckpoints(), await counters(indexer)),
        ~message="Each chain kept its block-101 checkpoint and re-indexed only block 102",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=1n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=4n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=4n, ~chain=1337, ~block=102, ~events=1),
        ],
        [{id: "total", count: 1003n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
      ))
      await indexer.usePostgresSql(
        async _ =>
          t.expect(
            await counterHistory(indexer),
            ~message="Each chain's history kept block 101 and re-indexed only block 102",
          ).toEqual([
            counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
            counterSet(~checkpointId=1n, ~chain=1337, ~count=1337n),
            counterSet(~checkpointId=4n, ~chain=100, ~count=1003n),
            counterSet(~checkpointId=4n, ~chain=1337, ~count=999n),
          ]),
      )
    },
  )
  // The diff rides on the next batch whatever produced it, and a sibling that
  // never stopped indexing produces one long before the reorg chain has
  // re-fetched anything. That batch has no progress of its own for the reorg
  // chain, so the rollback has to carry it: otherwise the chain's stored
  // progress outlives the checkpoints backing it, and a restart resumes past
  // blocks it never re-indexed.
  scenario->Scenario.it(
    "Persists the rolled-back progress when a sibling's batch carries the diff",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    // Each thread carries its own chains' rollbacks.
    ~onTwoHandlerThreads=false,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)

      // Only chain 100 progresses, so its batch is what carries the diff.
      await source100.expectItemsQueries([
        {coversBlock: 103, reply: Respond({items: [], latestFetchedBlockNumber: 104})},
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      t.expect(
        (
          await Promise.all2((counters(restarted), progressByChain(restarted))),
          await firstBlockAskedFor(source1337),
          await firstBlockAskedFor(source100),
        ),
        ~message="Chain 1337 resumes at the block the rollback took it back to",
      ).toEqual((
        (
          [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 1337n, chainId: 1337}],
          progress(~chain100="104", ~chain1337="101"),
        ),
        Some(102),
        Some(105),
      ))
    },
  )
  // Same write, with the reorg chain's sibling rolled back too: it is in the
  // rollback's progress rows *and* in the batch's, so the batch's later value
  // has to be the one that stands.
  crossChainScenario->Scenario.it(
    "Lets a batch's own progress win over the rollback's for the same chain",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337, ~sibling=source100)

      // The global rollback took chain 100 back to 101 as well; it re-fetches
      // past that before chain 1337 gets anywhere, and carries the diff.
      await source100.expectItemsQueries([
        {coversBlock: 102, reply: Respond({items: [], latestFetchedBlockNumber: 104})},
      ])
      await indexer.getBatchWritePromise()

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      t.expect(
        (
          await progressByChain(restarted),
          await firstBlockAskedFor(source1337),
          await firstBlockAskedFor(source100),
        ),
        ~message="Chain 100 resumes from what its batch reached, chain 1337 from where the rollback left it",
      ).toEqual((progress(~chain100="104", ~chain1337="101"), Some(102), Some(105)))
    },
  )
  // The superseding rollback recomputes progress from the checkpoints, and a
  // chain the superseded diff already moved can land on exactly the block it is
  // already at, reporting no move of its own. It is still a chain whose stored
  // progress the write has to correct, so the superseded diff's rows have to
  // survive into this one.
  scenario->Scenario.it(
    "Keeps a superseded diff's progress for a chain the new one leaves where it found it",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    // Each thread carries its own chains' rollbacks.
    ~onTwoHandlerThreads=false,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      // Chain 100's rollback lands first and is still unwritten when chain
      // 1337's supersedes it, which recomputes chain 100 back onto the 101 the
      // first diff already took it to.
      await reorgAtBlock102(~indexer, ~source=source100)
      await reorgAtBlock102(~indexer, ~source=source1337)

      // Only chain 1337 re-indexes, so its batch is what carries the merged
      // diff, including chain 100's progress row, which this rollback had no
      // move of its own to report.
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      t.expect(
        (await progressByChain(restarted), await firstBlockAskedFor(source100)),
        ~message="Chain 100 resumes at the block the first, superseded rollback took it back to",
      ).toEqual((progress(~chain100="101", ~chain1337="102"), Some(102)))
    },
  )

  // A rollback never moves a chain forward. When the superseded diff took its
  // chain below every checkpoint that chain has left, the rollback replacing it
  // recomputes that chain's progress from those same checkpoints: a block the
  // chain is no longer at. Only the chain that reorged this time is clamped to
  // its own fork block, so the superseded chain has to be held down by where the
  // first rollback already left it.
  //
  // Run on the cross-chain schema because the first rollback has to take both
  // chains back: an isolated one leaves the sibling ahead, and the reorg chain
  // then holds the fetch budget as the furthest behind, so the sibling never
  // gets to reorg on top of it. The scope reaches the same recompute either way.
  crossChainScenario->Scenario.it(
    "Keeps a superseded chain below the checkpoints the new rollback recomputes from",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveToDistantChain1337HashingBlock101(~indexer, ~source100, ~source1337)

      // Chain 1337 forks below block 150, its only checkpoint, at a block it
      // has hashed but holds no checkpoint at, so the rollback targets block
      // 101, clamping the block-150 checkpoint's recomputed 149 down to it.
      await reorgAt(
        ~indexer,
        ~source=source1337,
        ~sibling=source100,
        ~atBlock=150,
        ~scanned=[(101, #valid)],
      )

      t.expect(
        await progressByChain(indexer),
        ~message="Chain 1337 went back to the fork target, below its only checkpoint",
      ).toEqual(progress(~chain100="101", ~chain1337="101"))

      // No batch has carried that diff, so this reorg supersedes it. Chain 1337
      // is no longer the reorg chain, so its progress is recomputed from the
      // block-150 checkpoint still in the database, 49 blocks above where the
      // superseded rollback left it.
      await reorgAt(
        ~indexer,
        ~source=source100,
        ~sibling=source1337,
        ~atBlock=101,
        ~chunksAbove=false,
      )

      t.expect(
        (await progressByChain(indexer), await eventsByChain(indexer)),
        ~message="Chain 1337 stays at the fork block the superseded rollback took it to",
      ).toEqual((
        progress(~chain100="100", ~chain1337="100"),
        progress(~chain100="0", ~chain1337="0"),
      ))

      t.expect(
        await firstBlockAskedFor(source1337),
        ~message="Chain 1337 re-fetches from just above the fork, not from its lost checkpoint",
      ).toEqual(Some(101))
    },
  )

  // The fork block bounds where a rollback may leave a chain, whether or not the
  // chain still has a checkpoint at or below it. Recomputing progress from the
  // checkpoints alone lands on the block below the lowest one deleted, which
  // sits above the fork whenever the chain has no checkpoint in between: the
  // blocks between the fork and that checkpoint carried no events on the
  // orphaned chain, but the chain that replaced it can have its own.
  fullHistoryScenario->Scenario.it(
    "Holds a chain at its fork block when its next checkpoint is far above it",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveToDistantChain1337(~indexer, ~source100, ~source1337)

      // Chain 1337 has nothing hashed below block 150, so the rollback falls
      // back to block 100, the block below the reorg window, while the
      // recompute from the block-150 checkpoint it deletes would land on 149.
      await reorgAt(~indexer, ~source=source1337, ~atBlock=150, ~chunksAbove=false)

      t.expect(
        (await progressByChain(indexer), await firstBlockAskedFor(source1337)),
        ~message="Chain 1337 sits at the fork block and re-fetches every block above it",
      ).toEqual((progress(~chain100="151", ~chain1337="100"), Some(101)))
    },
  )

  scenario->Scenario.it(
    "Resumes from the checkpoints an isolated rollback left behind",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()

      t.expect(
        (
          await Promise.all2((counters(restarted), progressByChain(restarted))),
          await firstBlockAskedFor(source100),
          await firstBlockAskedFor(source1337),
        ),
        ~message="Both chains resume from block 103 with their rows intact",
      ).toEqual((
        (
          [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
          progress(~chain100="102", ~chain1337="102"),
        ),
        Some(103),
        Some(103),
      ))
    },
  )
  fullHistoryScenario->Scenario.it(
    "Keeps the sibling's full history when save_full_history is on",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)

      await indexer.usePostgresSql(
        async _ =>
          t.expect(
            await counterHistory(indexer),
            ~message="Chain 100 kept every history row it ever wrote",
          ).toEqual([
            counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
            counterSet(~checkpointId=1n, ~chain=1337, ~count=1337n),
            counterSet(~checkpointId=2n, ~chain=100, ~count=1002n),
            counterSet(~checkpointId=4n, ~chain=1337, ~count=999n),
          ]),
      )
      t.expect(
        (await counters(indexer), await indexer.queryCheckpoints()),
        ~message="Chain 100 kept every checkpoint it ever wrote",
      ).toEqual((
        [{id: "total", count: 1002n, chainId: 100}, {id: "total", count: 999n, chainId: 1337}],
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=1n, ~chain=1337, ~block=101, ~events=1),
          checkpoint(~id=2n, ~chain=100, ~block=102, ~events=1),
          checkpoint(~id=4n, ~chain=1337, ~block=102, ~events=1),
        ],
      ))
    },
  )
  // A resume trims each chain back to its own frontier. After an isolated
  // rollback the two frontiers differ: the rollback's diff moved chain 1337 to
  // an id of its own, while chain 100 kept indexing past it. A row of chain
  // 1337's that reached ClickHouse but never Postgres sits at an id chain 100 has
  // committed, and only chain 1337's copy goes.
  clickHouseScenario->Scenario.it(
    "Trims ClickHouse to each chain's own frontier on a resume after an isolated rollback",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)

      // Only chain 100 progresses, so its batch is what commits the rollback,
      // and it carries on past the id the diff gave chain 1337.
      await source100.expectItemsQueries([
        {coversBlock: 103, reply: Respond({items: [], latestFetchedBlockNumber: 104})},
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()
      await source100.expectItemsQueries([
        {
          coversBlock: 105,
          reply: Respond({
            items: [transfer(~block=105, ~count=1005n)],
            latestFetchedBlockNumber: 105,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      let highestCommitted = chainId =>
        indexer.queryCheckpoints()->Promise.thenResolve(
          checkpoints =>
            checkpoints->Array.reduce(
              0n,
              (highest, checkpoint) =>
                checkpoint.chainId->ChainId.toInt === chainId && checkpoint.id > highest
                  ? checkpoint.id
                  : highest,
            ),
        )
      let chain100Highest = await highestCommitted(100)
      let chain1337Highest = await highestCommitted(1337)

      // The history table rather than the view: what the resume removes is the
      // point, and the view only shows what survived the dedup.
      let database = TestClickHouse.currentDatabase()
      let queryHistory = () =>
        TestClickHouse.query(
          `SELECT chainId, count, envio_checkpoint_id FROM \`${database}\`.\`envio_history_Counter\` ORDER BY chainId, envio_checkpoint_id FORMAT JSONEachRow`,
        )->Promise.thenResolve(String.trim)
      let committed = await queryHistory()

      // A batch of chain 1337's that ClickHouse took and Postgres never did, at
      // an id chain 100 holds a committed row for.
      let torn = chain100Highest->BigInt.toString
      let _ = await TestClickHouse.query(
        `INSERT INTO \`${database}\`.\`envio_history_Counter\` (id, chainId, count, envio_checkpoint_id, envio_change) VALUES ('total', 1337, 999, ${torn}, 'SET')`,
      )
      let _ = await TestClickHouse.query(
        `INSERT INTO \`${database}\`.\`envio_checkpoints\` (chain_id, id, block_number, block_hash, events_processed) VALUES (1337, ${torn}, 150, NULL, 1)`,
      )

      source100.setAutoHeight(300)
      source1337.setAutoHeight(300)
      let restarted = await indexer.restart()
      await restarted.waitUntilIdle()

      t.expect(
        (chain100Highest > chain1337Highest, await queryHistory()),
        ~message="Chain 1337 lost the row above its own frontier, chain 100 kept its row at the same id",
      ).toEqual((true, committed))
    },
  )

  // ClickHouse is append-only, so a rollback reaches it as a diff row stamped with
  // the first checkpoint id after what the chain had committed, above the rows
  // it replaces, so it outranks them. Only the chain's own next batch lifts the
  // frontier past that id, though, and the view reads nothing above it: while a
  // sibling carries the diff, the frontier sits between the orphaned rows and
  // the diff meant to supersede them.
  clickHouseScenario->Scenario.it(
    "Reads back the rolled-back value while a sibling's batch carries the diff",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)

      // One block further on chain 1337, so the reorg chain is the one holding
      // the highest checkpoint when its own rows are orphaned.
      await source1337.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [transfer(~block=103, ~count=13373n)],
            latestFetchedBlockNumber: 103,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()

      await reorgAt(
        ~indexer,
        ~source=source1337,
        ~atBlock=103,
        ~scanned=[(101, #valid), (102, #valid)],
      )

      // Only chain 100 progresses, so its batch is what commits the diff, and
      // its own ids never reach the one the diff carries.
      await source100.expectItemsQueries([
        {coversBlock: 103, reply: Respond({items: [], latestFetchedBlockNumber: 104})},
        {partitionId: "0", reply: LeavePending},
      ])
      await indexer.getBatchWritePromise()
      await indexer.waitUntilIdle()

      let database = TestClickHouse.currentDatabase()
      t.expect(
        (
          (
            await TestClickHouse.query(
              `SELECT id, count, chainId FROM \`${database}\`.\`Counter\` ORDER BY chainId FORMAT JSONEachRow`,
            )
          )->String.trim,
          // The diff's own checkpoint, carrying the chain it belongs to and the
          // block the rollback left it on: nothing else would put it under the
          // frontier the view reads.

          (
            await TestClickHouse.query(
              `SELECT chain_id, id, block_number FROM \`${database}\`.\`envio_checkpoints\` WHERE block_hash IS NULL FORMAT JSONEachRow`,
            )
          )->String.trim,
        ),
        ~message="Chain 1337 reads back at block 102, not at the block its reorg orphaned",
      ).toEqual((
        `{"id":"total","count":"1002","chainId":100}
{"id":"total","count":"13372","chainId":1337}`,
        `{"chain_id":1337,"id":4,"block_number":102}`,
      ))
    },
  )

  clickHouseScenario->Scenario.it(
    "Rolls back the reorg chain alone in ClickHouse",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)

      await driveBothChainsToBlock102(~indexer, ~source100, ~source1337)
      await reorgAtBlock102(~indexer, ~source=source1337)
      await reindexBlock102(~indexer, ~source=source1337, ~count=999n)
      await indexer.waitUntilIdle()

      let database = TestClickHouse.currentDatabase()
      t.expect(
        (
          await TestClickHouse.query(
            `SELECT id, count, chainId FROM \`${database}\`.\`Counter\` ORDER BY chainId FORMAT JSONEachRow`,
          )
        )->String.trim,
        ~message="The view resolves chain 100's untouched row and chain 1337's re-indexed one",
      ).toEqual(`{"id":"total","count":"1002","chainId":100}
{"id":"total","count":"999","chainId":1337}`)
    },
  )

  singleChainScenario->Scenario.it(
    "Rolls back a lone chain that counts its own checkpoint ids",
    ~sources=[{chain: 100, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)

      await Scenario.enterReorgThreshold(~indexer, ~source=source100)
      await source100.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [transfer(~block=101, ~count=100n)],
            latestFetchedBlockNumber: 101,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source100.expectItemsQueries([
        {
          fromBlock: 102,
          reply: Respond({
            items: [transfer(~block=102, ~count=1002n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      await reorgAt(~indexer, ~source=source100, ~atBlock=102, ~scanned=[(101, #valid)])
      await reindexBlock102(~indexer, ~source=source100, ~count=999n)

      t.expect(
        (await indexer.queryCheckpoints(), await counters(indexer)),
        ~message="The lone chain rolled back and re-indexed on its own sequence",
      ).toEqual((
        [
          checkpoint(~id=1n, ~chain=100, ~block=101, ~events=1),
          checkpoint(~id=4n, ~chain=100, ~block=102, ~events=1),
        ],
        [{id: "total", count: 999n, chainId: 100}],
      ))
      await indexer.usePostgresSql(
        async _ =>
          t.expect(
            await counterHistory(indexer),
            ~message="The lone chain's history re-indexed on its own sequence",
          ).toEqual([
            counterSet(~checkpointId=1n, ~chain=100, ~count=100n),
            counterSet(~checkpointId=4n, ~chain=100, ~count=999n),
          ]),
      )
    },
  )
})
