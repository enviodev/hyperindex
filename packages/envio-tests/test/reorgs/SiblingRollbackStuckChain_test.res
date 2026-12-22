open Vitest

// A chain at head with a partition query in flight while a reorg on a sibling
// chain triggers a rollback: the epoch bump drops the in-flight response and
// prepareReorg/rollback rebuild the chain's partitions. Afterwards the chain
// must keep fetching. The incident on chain 42161 froze here: waits kept
// resolving block after block while getNextQuery never produced a query again.
let configYaml = (~name, ~extra="") =>
  `
name: ${name}${extra}
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
      - event: Deployed()
  - name: Pool
    events:
      - event: Swap()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address:
          - "0x0000000000000000000000000000000000000001"
          - "0x0000000000000000000000000000000000000002"
  - id: 137
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
`

let handlers = `
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Counter.set({ id: "total", count: event.params.value });
});

// Registers a dynamic Pool address, like the factory events the incident
// chain indexed. Re-runs when the block is re-fetched after a rollback. A
// contract of its own, so at the head it is fetched address-free in the
// ChainWide partition beside the config Token addresses that fit there.
indexer.contractRegister({ contract: "Token", event: "Deployed" }, async ({ context }) => {
  context.chain.Pool.add("0x0000000000000000000000000000000000000003");
});

indexer.onEvent({ contract: "Pool", event: "Swap" }, async () => {});
`

// The default cross-chain Counter keeps this on the global rollback path, where
// the sibling chain is rolled back along with the reorg chain.
let scenario = Scenario.make(~configYaml=configYaml(~name="sibling-rollback"), ~schema, ~handlers)

// The same incident with a per-chain schema, where the rollback stays isolated
// to the reorg chain: the sibling keeps its progress, and must still carry on
// fetching after its in-flight response is dropped.
let perChainScenario = Scenario.make(
  ~configYaml=configYaml(
    ~name="sibling-rollback-per-chain",
    ~extra="\ndisable_default_cross_chain: true",
  ),
  ~schema,
  ~handlers,
)

let setCounter = (~block, ~count: bigint): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->(Utils.magic: bigint => unknown)},
}

let registerPool = (~block): ScriptedSource.itemMock => {
  event: "Token.Deployed",
  blockNumber: block,
  logIndex: 1,
}

let sources: array<Scenario.sourceMock> = [
  {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes], pollingInterval: 1},
  {chain: 137, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes], pollingInterval: 1},
]

let victimProgress = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_progress_block"))
  ->Array.find(metric => metric.labels->Dict.get("chainId") === Some("1"))
  ->Option.map(metric => metric.value)

describe("Sibling-chain rollback with an in-flight query", () => {
  // Drives both chains to the head, leaves a victim-chain query in flight and
  // reorgs the sibling under it. Shared by the two schemas, which differ only in
  // how far the resulting rollback reaches.
  let runIncident = async (
    ~indexer: IndexerRunner.t,
    ~source: (int, ~index: int=?) => ScriptedSource.t,
  ) => {
    let victim = source(1)
    let sibling = source(137)
    victim.resolveGetHeightOrThrow(300)
    sibling.resolveGetHeightOrThrow(300)

    // Pre-threshold queries stop at 100 (head - maxReorgDepth).
    await victim.expectItemsQueries([
      {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      {partitionId: "1", fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
    ])
    await sibling.expectItemsQueries([
      {partitionId: "0", fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
    ])
    await indexer.getBatchWritePromise()

    // Post-threshold queries reach the head. The victim's response also
    // registers a dynamic Pool address at block 250, spawning a catch-up
    // partition mid-response like the incident chain's factory events. Both
    // partitions get the same response, the way the incident chain saw the
    // same factory events through every address partition.
    let victimItems = [setCounter(~block=200, ~count=1n), registerPool(~block=250)]
    await victim.expectItemsQueries([
      {
        partitionId: "0",
        fromBlock: 101,
        reply: Respond({items: victimItems, latestFetchedBlockNumber: 300}),
      },
      {
        partitionId: "1",
        fromBlock: 101,
        reply: Respond({items: victimItems, latestFetchedBlockNumber: 300}),
      },
    ])
    await sibling.expectItemsQueries([
      {
        partitionId: "0",
        fromBlock: 101,
        reply: Respond({
          items: [setCounter(~block=200, ~count=2n)],
          latestFetchedBlockNumber: 300,
        }),
      },
    ])
    await indexer.getBatchWritePromise()

    // At the head, the Pool contract is fetched address-free in the ChainWide
    // partition, which also takes the first Token address: one address per
    // partition leaves the second in its own. It re-reads from the Pool's
    // registration block up to the head.
    await victim.expectItemsQueries([
      {
        partitionId: "2",
        fromBlock: 250,
        reply: Respond({items: [], latestFetchedBlockNumber: 300}),
      },
    ])
    await indexer.waitUntilReady()

    // New block on the victim chain. The first partition queries it; its
    // response lands, which schedules the tick that sends the second
    // partition's query; that one stays in flight through the rollback,
    // like partition 7 in the incident.
    // The chain re-polls at its own cadence through the rollback, so give it a
    // standing answer rather than one answer per poll.
    victim.setAutoHeight(301)
    await victim.expectItemsQueries([
      {
        partitionId: "1",
        fromBlock: 301,
        reply: Respond({items: [], latestFetchedBlockNumber: 301}),
      },
    ])
    await victim.expectItemsQueries([{partitionId: "2", fromBlock: 301, reply: LeavePending}])

    // Reorg on the sibling chain: block 300 comes back with a different hash.
    sibling.setAutoHeight(301)
    let reorgsBefore = sibling.reorgCallCount()
    await sibling.expectItemsQueries([
      {
        fromBlock: 301,
        reply: Respond({
          items: [],
          latestFetchedBlockNumber: 301,
          prevRangeLastBlock: {blockNumber: 300, blockHash: "0x300a"},
        }),
      },
    ])
    await Scenario.waitUntil(
      () => sibling.reorgCallCount() > reorgsBefore,
      ~message="the sibling's reorg to be detected",
    )
    // The victim's in-flight response lands inside the rollback window,
    // after the reorg was detected but before the rollback applied.
    await victim.expectItemsQueries([
      {
        partitionId: "2",
        fromBlock: 301,
        reply: Respond({items: [], latestFetchedBlockNumber: 301}),
      },
    ])
    // The depth search asks about block 200, which the source still agrees with.
    await sibling.expectBlockHashLookup({
      blockNumbers: [200],
      reply: [{blockNumber: 200, blockHash: "0x200", blockTimestamp: 200}],
    })
    await indexer.getRollbackReadyPromise()

    let progressAfterRollback = await victimProgress(indexer)

    // Both chains must resume fetching after the rollback and refetch their
    // rolled-back ranges. The victim chain is wedged if it never catches back
    // up to the head.
    victim.setAutoHeight(302)
    sibling.setAutoHeight(302)
    progressAfterRollback
  }

  scenario->Scenario.it(
    "chain keeps fetching after its in-flight response is dropped by a sibling rollback",
    ~sources,
    // Two addresses on chain 1 -> two partitions, so one partition's query
    // can stay in flight while the other's response lands.
    ~maxAddrInPartition=1,
    ~sourceTiming={reducedPollingInterval: 1},
    async (~t, ~indexer, ~source) => {
      let progressAfterRollback = await runIncident(~indexer, ~source)
      let victim = source(1)
      let sibling = source(137)

      // Both victim partitions refetch from above block 200, its last kept checkpoint,
      // re-registering the pruned dynamic address when its block is re-delivered.
      await victim.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 201,
          reply: Respond({items: [registerPool(~block=250)], latestFetchedBlockNumber: 302}),
        },
        {
          partitionId: "1",
          fromBlock: 201,
          reply: Respond({items: [registerPool(~block=250)], latestFetchedBlockNumber: 302}),
        },
      ])
      await sibling.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 201,
          reply: Respond({items: [], latestFetchedBlockNumber: 302}),
        },
      ])
      await victim.expectItemsQueries([
        // The re-registered Pool address catches up on its own, since the
        // ChainWide partition's query went out before it was registered.
        {
          partitionId: "2",
          fromBlock: 250,
          reply: Respond({items: [], latestFetchedBlockNumber: 302}),
        },
      ])
      await indexer.waitUntilIdle()

      t.expect(
        (progressAfterRollback, await victimProgress(indexer)),
        ~message="the victim chain gives back the progress the global rollback took, then catches up again",
      ).toEqual((Some("200"), Some("302")))
    },
  )

  perChainScenario->Scenario.it(
    "chain keeps fetching and is never rolled back when the reorg stays isolated",
    ~sources,
    ~maxAddrInPartition=1,
    ~sourceTiming={reducedPollingInterval: 1},
    async (~t, ~indexer, ~source) => {
      let progressAfterRollback = await runIncident(~indexer, ~source)
      let victim = source(1)
      let sibling = source(137)

      await sibling.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 201,
          reply: Respond({items: [], latestFetchedBlockNumber: 302}),
        },
      ])
      // Only the query the rollback dropped is re-issued.
      await victim.expectItemsQueries([
        {
          partitionId: "2",
          fromBlock: 301,
          reply: Respond({items: [], latestFetchedBlockNumber: 302}),
        },
      ])
      await victim.expectItemsQueries([
        {
          partitionId: "1",
          fromBlock: 302,
          reply: Respond({items: [], latestFetchedBlockNumber: 302}),
        },
      ])
      await indexer.waitUntilIdle()

      t.expect(
        (progressAfterRollback, await victimProgress(indexer)),
        ~message="the victim chain keeps its progress and only re-issues the query the rollback dropped",
      ).toEqual((Some("300"), Some("302")))
    },
  )
})

// https://github.com/enviodev/hyperindex/pull/1907#discussion_r4768909867
// A chain with no dynamic contract: a wildcard event gives it an address-free
// partition from the start, beside its config Oracle partition. At the head
// the Oracle folds in, and is retired while its query is in flight.
let retiredScenario = Scenario.make(
  ~configYaml=`
name: sibling-rollback-retired
disable_default_cross_chain: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 value)
  - name: Oracle
    events:
      - event: Updated()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Oracle
        address: "0x00000000000000000000000000000000000000aa"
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
  ~schema,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer", wildcard: true }, async () => {});
indexer.onEvent({ contract: "Oracle", event: "Updated" }, async () => {});
`,
)

describe("Sibling-chain rollback with a retired partition in flight", () => {
  retiredScenario->Scenario.it(
    "keeps the chain fetching past where the retired partition stopped",
    ~sources,
    ~sourceTiming={reducedPollingInterval: 1},
    async (~t, ~indexer, ~source) => {
      let victim = source(1)
      let sibling = source(137)
      let oracle = "0x00000000000000000000000000000000000000aa"
      let byOracle = (query: ScriptedSource.pendingItemsQuery) =>
        query->ScriptedSource.addresses->Array.map(Address.toString) == [oracle]
      let addressFree = (query: ScriptedSource.pendingItemsQuery) =>
        query->ScriptedSource.addresses->Array.length === 0
      victim.resolveGetHeightOrThrow(1000)
      sibling.resolveGetHeightOrThrow(1000)
      // Below the reorg window both chains read to 800.
      await victim.expectItemsQueries([
        {fromBlock: 1, where: byOracle, reply: Respond({items: []})},
        {fromBlock: 1, where: addressFree, reply: Respond({items: []})},
      ])
      await sibling.expectItemsQueries([{fromBlock: 1, reply: Respond({items: []})}])
      await indexer.getBatchWritePromise()

      // The Oracle partition gets ahead of the address-free one, and both
      // have their next query out when the next head arrives.
      await victim.expectItemsQueries([
        {
          fromBlock: 801,
          where: byOracle,
          reply: Respond({items: [], latestFetchedBlockNumber: 900}),
        },
        {
          fromBlock: 801,
          where: addressFree,
          reply: Respond({items: [], latestFetchedBlockNumber: 850}),
        },
      ])
      await sibling.expectItemsQueries([
        {fromBlock: 801, reply: Respond({items: [], latestFetchedBlockNumber: 1000})},
      ])
      await victim.expectItemsQueries([
        {fromBlock: 901, where: byOracle, reply: LeavePending},
        {fromBlock: 851, where: addressFree, reply: LeavePending},
      ])

      // The next head: the Oracle folds into the address-free partition, which
      // asks from 851 with the Oracle's address. The two old partitions are
      // retired with their queries in flight.
      victim.setAutoHeight(1001)
      await victim.expectItemsQueries([
        {fromBlock: 901, where: byOracle, reply: LeavePending},
        {fromBlock: 851, where: addressFree, reply: LeavePending},
        {fromBlock: 851, where: byOracle, reply: LeavePending},
      ])

      // A reorg on the sibling drops every chain's queries in flight. The
      // victim's own progress is untouched.
      let dropped = victim.pendingItemsQueries->Array.copy
      sibling.setAutoHeight(1001)
      let reorgsBefore = sibling.reorgCallCount()
      await sibling.expectItemsQueries([
        {
          fromBlock: 1001,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 1001,
            prevRangeLastBlock: {blockNumber: 1000, blockHash: "0x1000a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => sibling.reorgCallCount() > reorgsBefore,
        ~message="the sibling's reorg to be detected",
      )
      await indexer.getRollbackReadyPromise()

      victim.setAutoHeight(1002)
      await victim.expectItemsQueries([
        {
          fromBlock: 851,
          where: query => query->byOracle && !(dropped->Array.includes(query)),
          reply: Respond({items: [], latestFetchedBlockNumber: 1002}),
        },
        {where: query => dropped->Array.includes(query), reply: LeavePending},
      ])
      await indexer.waitUntilIdle()

      t.expect(
        await victimProgress(indexer),
        ~message="the victim chain gets past block 850, where the retired partitions stopped",
      ).toEqual(Some("1002"))
    },
  )
})
