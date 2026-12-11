open Vitest

// The FinalizingIndexes phase flushes the writes, builds the schema indexes and
// then commits `ready_at`, each a step a reorg can land in. Wherever it lands,
// the indexer ends where a run without it would: ready, with the new chain
// indexed. Before the stamp the reorg's rollback goes first, since being ready
// then would switch to realtime ahead of a rollback that rewinds what the
// indexer was ready for. Once the stamp is on its way the reorg is one in
// realtime.
let scenario = Scenario.make(
  ~configYaml=`
name: finalize-during-reorg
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

type counter = {id: string, count: bigint}

external toUnknown: bigint => unknown = "%identity"

let setCounter = (~block, ~count): MockSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->toUnknown},
}

// The storage call a case holds while the reorg lands.
type step = Flush | BuildSchemaIndexes | SetReadyAt

let stepName = step =>
  switch step {
  | Flush => "the flush"
  | BuildSchemaIndexes => "the index build"
  | SetReadyAt => "the ready_at commit"
  }

let rollbackLog = "Started rollback on reorg"
let readyLog = "Ready. Fully indexed for queries."

describe("Finalizing the backfill", () => {
  [
    (Flush, [rollbackLog], [rollbackLog, readyLog]),
    (BuildSchemaIndexes, [rollbackLog], [rollbackLog, readyLog]),
    (SetReadyAt, [readyLog, rollbackLog], [readyLog, rollbackLog]),
  ]->Array.forEach(((step, logsBeforeRefetch, logs)) => {
    // Installed by `mapStorage`, an argument to the test rather than part of
    // its body, so the handles live out here where both reach them.
    let isGateArmed = ref(false)
    let heldCalls = ref(0)
    let releaseGate = ref(() => ())
    let gate = Promise.make((resolve, _) => releaseGate := resolve)
    let hold = async (heldStep, call) => {
      if isGateArmed.contents && heldStep == step {
        heldCalls := heldCalls.contents + 1
        await gate
      }
      await call()
    }

    scenario->Scenario.it(
      `ends ready on the new chain when a reorg lands during ${step->stepName}`,
      ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
      ~reorgThresholdReadyTolerance=0,
      ~mapStorage=storage => {
        ...storage,
        writeBatch: (
          ~batch,
          ~rollback,
          ~checkpoints,
          ~config,
          ~updatedEffectsCache,
          ~updatedEntities,
          ~registeredAddresses,
          ~chainMetaData,
          ~onWrite,
        ) =>
          hold(
            Flush,
            () =>
              storage.writeBatch(
                ~batch,
                ~rollback,
                ~checkpoints,
                ~config,
                ~updatedEntities,
                ~registeredAddresses,
                ~updatedEffectsCache,
                ~chainMetaData,
                ~onWrite,
              ),
          ),
        buildSchemaIndexes: (~chainIds) =>
          hold(BuildSchemaIndexes, () => storage.buildSchemaIndexes(~chainIds)),
        setReadyAt: (~chainIds, ~readyAt) =>
          hold(SetReadyAt, () => storage.setReadyAt(~chainIds, ~readyAt)),
      },
      async (~t, ~indexer, ~source) => {
        let mock = source(1)
        await Scenario.enterReorgThreshold(~indexer, ~source=mock)

        // The batch to the head catches the chain up, and finalizing stops at
        // the held step.
        isGateArmed := true
        await mock.expectItemsQueries([
          {
            fromBlock: 101,
            reply: Respond({
              items: [setCounter(~block=200, ~count=1n), setCounter(~block=280, ~count=2n)],
              latestFetchedBlockNumber: 300,
            }),
          },
        ])
        await Scenario.waitUntil(
          () =>
            heldCalls.contents > 0 &&
              indexer.allLogsAsJson()->Array.some(
                line =>
                  switch line->Dict.get("msg") {
                  | Some(String(msg)) => msg->String.startsWith("Building database indexes.")
                  | _ => false
                  },
              ),
          ~message=step->stepName,
        )

        // The next head's range reports a different hash for block 300: a
        // reorg while the step is held.
        mock.resolveGetHeightOrThrow(301)
        await mock.expectItemsQueries([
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
          () => mock.getBlockHashesCalls->Utils.Array.notEmpty,
          ~message="the reorg depth lookup",
        )
        isGateArmed := false
        releaseGate.contents()

        // Blocks above 250 are orphaned, so the rollback goes back to block
        // 200, the last one the chain scanned below them: the block-280 write
        // rolls back.
        let _ = mock->Scenario.answerBlockHashLookups(~validUpTo=250)
        await indexer.getRollbackReadyPromise()
        await mock.expectItemsQueries([{fromBlock: 201, reply: LeavePending}])
        await indexer.waitUntilIdle()
        let readLogs = () =>
          indexer.allLogsAsJson()->Array.filterMap(
            line =>
              switch line->Dict.get("msg") {
              | Some(String(msg)) if msg == rollbackLog || msg == readyLog => Some(msg)
              | _ => None
              },
          )
        let logsBeforeRefetchRead = readLogs()

        // The new chain holds a block-290 write instead.
        mock.pendingItemsQueries->Array.forEach(
          query =>
            (query->MockSource.control).respond({
              items: [setCounter(~block=290, ~count=3n)],
              latestFetchedBlockNumber: 301,
            }),
        )
        await indexer.waitUntilIdle()

        let counters: array<counter> = await indexer.query("Counter")
        t.expect({
          "logsBeforeRefetch": logsBeforeRefetchRead,
          "logs": readLogs(),
          "isReady": (await indexer.queryChains())->Array.map(
            chain => chain.readyAt->Option.isSome,
          ),
          "counters": counters,
        }).toEqual({
          "logsBeforeRefetch": logsBeforeRefetch,
          "logs": logs,
          "isReady": [true],
          "counters": [{id: "total", count: 3n}],
        })
      },
    )
  })
})

let chainYaml = (~id) =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

// Two chains finalize together, and a supervised split run reaches the phase
// only once its supervisor releases it: `Scenario.it` runs this case both ways.
let twoChainScenario = Scenario.make(
  ~configYaml=`
name: finalize-during-reorg-two-chains
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:${chainYaml(~id=1)}${chainYaml(~id=137)}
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

let isBuildGateArmed = ref(false)
let heldBuilds = ref(0)
let releaseBuild = ref(() => ())

describe("Finalizing the backfill of two chains", () => {
  twoChainScenario->Scenario.it(
    "ends ready on the new chain when one chain reorgs during the index build",
    ~sources=[
      {chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
      {chain: 137, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]},
    ],
    ~reorgThresholdReadyTolerance=0,
    ~mapStorage=storage => {
      ...storage,
      buildSchemaIndexes: async (~chainIds) => {
        if isBuildGateArmed.contents {
          heldBuilds := heldBuilds.contents + 1
          await Promise.make((resolve, _) => releaseBuild := resolve)
        }
        await storage.buildSchemaIndexes(~chainIds)
      },
    },
    async (~t, ~indexer, ~source) => {
      // Each run of the case starts from a fresh gate.
      isBuildGateArmed := true
      heldBuilds := 0
      let reorged = source(1)
      let sibling = source(137)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=reorged),
        Scenario.enterReorgThreshold(~indexer, ~source=sibling),
      ))
      await reorged.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=200, ~count=1n), setCounter(~block=280, ~count=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await sibling.expectItemsQueries([
        {fromBlock: 101, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await Scenario.waitUntil(() => heldBuilds.contents > 0, ~message="the index build")

      reorged.resolveGetHeightOrThrow(301)
      await reorged.expectItemsQueries([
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
        () => reorged.getBlockHashesCalls->Utils.Array.notEmpty,
        ~message="the reorg depth lookup",
      )
      isBuildGateArmed := false
      releaseBuild.contents()
      let _ = reorged->Scenario.answerBlockHashLookups(~validUpTo=250)
      await indexer.getRollbackReadyPromise()

      // The new chain holds a block-290 write instead.
      await reorged.expectItemsQueries([
        {
          fromBlock: 201,
          reply: Respond({
            items: [setCounter(~block=290, ~count=3n)],
            latestFetchedBlockNumber: 301,
          }),
        },
      ])
      await indexer.waitUntilIdle()

      let counters: array<counter> = await indexer.query("Counter")
      t.expect({
        "logs": indexer.allLogsAsJson()->Array.filterMap(line =>
          switch line->Dict.get("msg") {
          | Some(String(msg)) if msg == rollbackLog || msg == readyLog => Some(msg)
          | _ => None
          }
        ),
        "isReady": (await indexer.queryChains())->Array.map(chain => chain.readyAt->Option.isSome),
        "counters": counters,
      }).toEqual({
        "logs": [rollbackLog, readyLog, readyLog],
        "isReady": [true, true],
        "counters": [{id: "total", count: 3n}],
      })
    },
  )
})
