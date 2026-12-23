open Vitest

// A chain a sibling's reorg takes back drops the block hashes above where it
// lands, and only a refetch that starts right above a hash it still keeps can
// tell that the chain had a reorg of its own. Every chain here ends up on a
// fork the indexer has not been told about: what it stores at the end has to
// come from that fork alone.
let configYaml = (~name, ~startBlock=1, ~batchSize=5000) =>
  `
name: ${name}
full_batch_size: ${batchSize->Int.toString}
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:
  - id: 100
    rpc:
      url: https://rpc100.example.test
      for: sync
    start_block: ${startBlock->Int.toString}
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 1337
    rpc:
      url: https://rpc1337.example.test
      for: sync
    start_block: ${startBlock->Int.toString}
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`

// Default cross-chain entities, so a reorg on one chain takes both back.
let schema = `
type Seen {
  id: ID!
  value: BigInt!
}
type Runs {
  id: ID!
  count: Int!
}
`

let onTransfer = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Seen.set({ id: context.chain.id + "-" + event.block.number, value: event.params.value });
});
`

let scenario = Scenario.make(
  ~configYaml=configYaml(~name="sibling-own-reorg"),
  ~schema,
  ~handlers=onTransfer,
)

// A block handler selecting no fields runs on blocks no source reads, so block
// 130 has no hash. Chain 100's page to block 150 arrives while it runs, and with
// a batch size of one item the page would be the next batch, and block 130 the
// last one chain 1337 keeps.
@val external globalThis: {..} = "globalThis"

let blockHandlerScenario = Scenario.make(
  ~configYaml=configYaml(~name="sibling-own-reorg-block-handler", ~batchSize=1),
  ~schema,
  ~handlers=onTransfer ++ `
indexer.onBlock(
  {
    name: "runs",
    where: ({ chain }) =>
      chain.id === 1337 ? { block: { number: { _gte: 130, _lte: 130 } } } : false,
  },
  async ({ block, context }) => {
    await (globalThis as any).duringBlockHandler();
    const runs = await context.Runs.getOrCreate({ id: "" + block.number, count: 0 });
    context.Runs.set({ ...runs, count: runs.count + 1 });
  },
);
`,
)

// Every block either chain reads can still reorg.
let startsInWindowScenario = Scenario.make(
  ~configYaml=configYaml(~name="sibling-own-reorg-starts-in-window", ~startBlock=120),
  ~schema,
  ~handlers=onTransfer,
)

// Chain 1337 has a block handler selecting no fields and nothing to fetch, so
// none of its checkpoints has a hash.
let blockHandlerOnlyScenario = Scenario.make(
  ~configYaml=`
name: sibling-own-reorg-block-handler-only
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
chains:
  - id: 100
    rpc:
      url: https://rpc100.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
  - id: 1337
    rpc:
      url: https://rpc1337.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
`,
  ~schema,
  ~handlers=onTransfer ++ `
indexer.onBlock(
  {
    name: "runs",
    where: ({ chain }) =>
      chain.id === 1337 ? { block: { number: { _gte: 130, _every: 50 } } } : false,
  },
  async ({ block, context }) => {
    const runs = await context.Runs.getOrCreate({ id: "" + block.number, count: 0 });
    context.Runs.set({ ...runs, count: runs.count + 1 });
  },
);
`,
)

type seen = {id: string, value: bigint}
type runs = {id: string, count: int}

let transfer = (block, value: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": value->(Utils.magic: bigint => unknown)},
}

// The chain a source serves: its events, and the first block of the fork it is
// on, whose hashes differ from the ones first served.
type served = {transfers: array<ScriptedSource.itemMock>, forkedFrom?: int}

let hashOn = (served, blockNumber) =>
  switch served.forkedFrom {
  | Some(forkedFrom) if blockNumber >= forkedFrom => `0x${blockNumber->Int.toString}a`
  | _ => `0x${blockNumber->Int.toString}`
  }

let answerFrom = (served, source: ScriptedSource.t, ~head) => {
  if source.getBlockHashesCalls->Array.length > 0 {
    let requested = source.getBlockHashesCalls->Array.flat
    source.getBlockHashesCalls->Utils.Array.clearInPlace
    source.resolveGetBlockHashes(
      requested->Array.map((blockNumber): ScriptedSource.blockData => {
        blockNumber,
        blockHash: served->hashOn(blockNumber),
        blockTimestamp: blockNumber,
      }),
    )
  }
  source.pendingItemsQueries
  ->Array.copy
  ->Array.forEach(query => {
    let toBlock = switch query.toBlock {
    | Bounded(toBlock) => Pervasives.min(toBlock, head)
    | Unbounded => head
    }
    (query->ScriptedSource.control).respond({
      items: served.transfers->Array.filter(item =>
        item.blockNumber >= query.fromBlock && item.blockNumber <= toBlock
      ),
      latestFetchedBlockNumber: toBlock,
      latestFetchedBlockHash: served->hashOn(toBlock),
      prevRangeLastBlock: {
        blockNumber: query.fromBlock - 1,
        blockHash: served->hashOn(query.fromBlock - 1),
      },
    })
  })
}

let sources: array<Scenario.sourceMock> = [
  {chain: 100, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
  {chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
]

// Chain 100 turns out reorged above block 110, while chain 1337 silently moves
// to `fork`.
let reorgChain100 = async (
  ~indexer: IndexerRunner.t,
  ~source: (int, ~index: int=?) => ScriptedSource.t,
  ~fork: served,
) => {
  let source100 = source(100)
  let source1337 = source(1337)
  // What chain 1337 asked for before the rollback is void.
  source1337.dropPendingCalls()
  let reorgsBefore = source100.reorgCallCount()
  await source100.expectItemsQueries([
    {
      fromBlock: 151,
      reply: Respond({
        items: [],
        prevRangeLastBlock: {blockNumber: 150, blockHash: "0x150a"},
      }),
    },
    // The ranges above, void once the reorg is found.
    {partitionId: "0", reply: LeavePending},
  ])
  await Scenario.waitUntil(
    () => source100.reorgCallCount() > reorgsBefore,
    ~message="chain 100's reorg to be detected",
  )
  let chain100 = {transfers: [transfer(110, 1n), transfer(150, 2n)], forkedFrom: 111}
  await Scenario.answerUntilSettled(~indexer, ~source=source100, ~sibling=source1337, () => {
    chain100->answerFrom(source100, ~head=300)
    fork->answerFrom(source1337, ~head=300)
  })
  await indexer.waitUntilIdle()
}

// Both chains read blocks 101 to 110, then 111 to 150, each range ending on an
// event. Chain 1337 writes its block 150 after chain 100 does, so the reorg of
// chain 100 removes it, and keeps what chain 1337 wrote before.
let reorgBothChains = async (
  ~indexer: IndexerRunner.t,
  ~source: (int, ~index: int=?) => ScriptedSource.t,
  ~fork: served,
  ~chain100ReadsDuringBlockHandler=false,
) => {
  let source100 = source(100)
  let source1337 = source(1337)
  let _ = await Promise.all2((
    Scenario.enterReorgThreshold(~indexer, ~source=source100),
    Scenario.enterReorgThreshold(~indexer, ~source=source1337),
  ))
  for index in 0 to 1 {
    let (fromBlock, toBlock) = index === 0 ? (101, 110) : (111, 150)
    let query: ScriptedSource.expectedItemsQuery = {
      fromBlock,
      reply: Respond({items: [transfer(toBlock, 1n)], latestFetchedBlockNumber: toBlock}),
    }
    let chain100Reads = async () => await source100.expectItemsQueries([query])
    if chain100ReadsDuringBlockHandler && fromBlock === 111 {
      globalThis["duringBlockHandler"] = async () => {
        globalThis["duringBlockHandler"] = () => ()
        await chain100Reads()
        // Asking for more, so the page is in its buffer.
        await source100.expectItemsQueries([{fromBlock: 151, reply: LeavePending}])
      }
    } else {
      await chain100Reads()
    }
    await source1337.expectItemsQueries([query])
    await indexer.waitUntilIdle()
  }

  await reorgChain100(~indexer, ~source, ~fork)
}

let seen = async (indexer: IndexerRunner.t): array<seen> =>
  (await indexer.query("Seen"))->Array.toSorted((a: seen, b: seen) => String.compare(a.id, b.id))

describe("A chain with its own reorg, rolled back by a sibling's", () => {
  scenario->Scenario.it(
    "drops the orphaned rows it wrote below where the sibling's rollback took it",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      await reorgBothChains(
        ~indexer,
        ~source,
        ~fork={transfers: [transfer(120, 3n)], forkedFrom: 105},
      )
      t.expect(await seen(indexer)).toEqual([
        {id: "100-110", value: 1n},
        {id: "100-150", value: 2n},
        {id: "1337-120", value: 3n},
      ])
    },
  )

  scenario->Scenario.it(
    "indexes the fork's events between its last kept block and the first one rolled back",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      await reorgBothChains(
        ~indexer,
        ~source,
        ~fork={transfers: [transfer(110, 1n), transfer(120, 3n)], forkedFrom: 111},
      )
      t.expect(await seen(indexer)).toEqual([
        {id: "100-110", value: 1n},
        {id: "100-150", value: 2n},
        {id: "1337-110", value: 1n},
        {id: "1337-120", value: 3n},
      ])
    },
  )

  blockHandlerScenario->Scenario.it(
    "indexes the fork's events below a block handler's run whose block has no hash",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      await reorgBothChains(
        ~indexer,
        ~source,
        ~fork={transfers: [transfer(110, 1n), transfer(120, 3n)], forkedFrom: 111},
        ~chain100ReadsDuringBlockHandler=true,
      )
      t.expect(((await indexer.query("Runs"): array<runs>), await seen(indexer))).toEqual((
        [{id: "130", count: 1}],
        [
          {id: "100-110", value: 1n},
          {id: "100-150", value: 2n},
          {id: "1337-110", value: 1n},
          {id: "1337-120", value: 3n},
        ],
      ))
    },
  )

  startsInWindowScenario->Scenario.it(
    "goes back no further than the chains' start",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)
      await Scenario.resolveInitialHeight(~source=source1337, ~head=300)
      await Scenario.resolveInitialHeight(~source=source100, ~head=300)
      let reply = ScriptedSource.Respond({
        items: [transfer(150, 1n)],
        latestFetchedBlockNumber: 150,
      })
      await source100.expectItemsQueries([{fromBlock: 120, reply}])
      await source1337.expectItemsQueries([{fromBlock: 120, reply}])
      await indexer.getBatchWritePromise()
      source1337.dropPendingCalls()
      await source100.expectItemsQueries([
        {
          fromBlock: 151,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 150, blockHash: "0x150a"},
          }),
        },
      ])
      await source100.expectBlockHashLookup({
        blockNumbers: [119],
        reply: [{blockNumber: 119, blockHash: "0x119a", blockTimestamp: 119}],
      })
      source100.getBlockHashesCalls->Utils.Array.clearInPlace
      await indexer.getRollbackReadyPromise()
      // Both sources hold an event at block 110, before the chains' start.
      let served = {transfers: [transfer(110, 5n), transfer(150, 2n)], forkedFrom: 105}
      await Scenario.answerUntilSettled(
        ~indexer,
        ~source=source100,
        ~sibling=source1337,
        () => {
          served->answerFrom(source100, ~head=300)
          served->answerFrom(source1337, ~head=300)
        },
      )
      await indexer.waitUntilIdle()

      let rolledBackTo =
        indexer.allLogsAsJson()
        ->Array.filter(line => line->Dict.get("msg") == Some(JSON.String("Rollbacked")))
        ->Array.map(line => (line->Dict.get("chainId"), line->Dict.get("toBlock")))
      t.expect((rolledBackTo, await seen(indexer))).toEqual((
        [
          (Some(JSON.Number(100.)), Some(JSON.Number(119.))),
          (Some(JSON.Number(1337.)), Some(JSON.Number(119.))),
        ],
        [{id: "100-150", value: 2n}, {id: "1337-150", value: 2n}],
      ))
    },
  )

  blockHandlerOnlyScenario->Scenario.it(
    "runs a block handler once on a block without a hash that a rollback after a restart keeps",
    ~sources,
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)
      await Scenario.resolveInitialHeight(~source=source1337, ~head=200)
      await Scenario.enterReorgThreshold(~indexer, ~source=source100)
      await indexer.waitUntilIdle()
      await source100.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({items: [transfer(110, 1n)], latestFetchedBlockNumber: 110}),
        },
      ])
      await indexer.waitUntilIdle()
      await source100.expectItemsQueries([
        {
          fromBlock: 111,
          reply: Respond({items: [transfer(150, 1n)], latestFetchedBlockNumber: 150}),
        },
      ])
      await indexer.waitUntilIdle()
      // Runs the block handler on block 230, which the rollback removes. It keeps
      // blocks 130 and 180, written before chain 100's block 150.
      source1337.resolveGetHeightOrThrow(250)
      await indexer.waitUntilIdle()

      source100.setAutoHeight(300)
      source1337.setAutoHeight(250)
      let restarted = await indexer.restart()
      await source100.expectItemsQueries([
        {
          fromBlock: 151,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 150, blockHash: "0x150a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source100.getBlockHashesCalls->Utils.Array.notEmpty,
        ~message="chain 100's reorg to be detected",
      )
      let fork = {transfers: [transfer(110, 1n), transfer(150, 2n)], forkedFrom: 111}
      await Scenario.answerUntilSettled(
        ~indexer=restarted,
        ~source=source100,
        () => fork->answerFrom(source100, ~head=300),
      )
      await restarted.waitUntilIdle()

      let runs =
        (await restarted.query("Runs"): array<runs>)->Array.toSorted(
          (a, b) => String.compare(a.id, b.id),
        )
      t.expect((runs, await seen(restarted))).toEqual((
        [{id: "130", count: 1}, {id: "180", count: 1}, {id: "230", count: 1}],
        [{id: "100-110", value: 1n}, {id: "100-150", value: 2n}],
      ))
    },
  )
})
