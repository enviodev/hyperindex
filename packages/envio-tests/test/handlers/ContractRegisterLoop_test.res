open Vitest

// contractRegister runs in its own loop over the chain buffer, not inside the
// response that delivered its event.
let scenario = Scenario.make(
  ~configYaml=`
name: contract-register-loop
rollback_on_reorg: true
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 1500
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
)

// Past 32 bits: a chain id the config accepts, as any safe integer.
let wideChainId: int = %raw(`4294967297`)

let wideChainScenario = Scenario.make(
  ~configYaml=`
name: contract-register-loop-wide-chain-id
rollback_on_reorg: true
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 4294967297
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 1500
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
)

// No reorg depth, so a chain held back from realtime still fetches to the head.
let realtimeScenario = Scenario.make(
  ~configYaml=`
name: contract-register-loop-realtime
rollback_on_reorg: false
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
)

let methods = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

let address = n => `0x${n->Int.toString->String.padStart(40, "0")}`->Address.unsafeFromString

type registerOps = {add: Address.t => unit}
type registerContext = {chain: {"Gravatar": registerOps}}

let heldRegister = (
  ~blockNumber,
  ~gate: ScriptedSource.Gate.t,
  addresses,
): ScriptedSource.itemMock => {
  blockNumber,
  logIndex: 0,
  contractRegister: async args => {
    await gate.wait()
    let context = args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
    addresses->Array.forEach(address => context.chain["Gravatar"].add(address))
  },
}

let dynamicAddresses = async (indexer: IndexerRunner.t) =>
  (await indexer.queryAddresses())
  ->Array.filter(row => row.registrationBlock !== -1)
  ->Array.map(row => (row.address->Address.toString, row.registrationBlock))

describe("contractRegister loop", () => {
  scenario->Scenario.it(
    "does not hold back the next query of the partition that delivered the event",
    ~sources=[{chain: 1337, methods}],
    async (~t, ~indexer as _, ~source) => {
      let sourceMock = source(1337)
      let gate = ScriptedSource.Gate.make()
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: [heldRegister(~blockNumber=3, ~gate, [address(1)])],
            latestFetchedBlockNumber: 5,
          }),
        },
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(() => gate.entered.contents > 0, ~message="the contractRegister")
      let pendingWhileHeld =
        sourceMock.pendingItemsQueries->Array.map(query => (query.partitionId, query.fromBlock))
      gate.release()
      t.expect(pendingWhileHeld).toEqual([("0", 6)])
    },
  )

  scenario->Scenario.it(
    "registers nothing from a contractRegister a rollback overtook",
    ~sources=[{chain: 1337, methods}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      let gate = ScriptedSource.Gate.make()
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({items: [], latestFetchedBlockNumber: 499}),
        },
      ])
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 500,
          reply: Respond({
            items: [heldRegister(~blockNumber=620, ~gate, [address(1)])],
            latestFetchedBlockNumber: 650,
          }),
        },
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(() => gate.entered.contents > 0, ~message="the contractRegister")
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 651,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 700,
            prevRangeLastBlock: {blockNumber: 650, blockHash: "0x650a"},
          }),
        },
      ])
      await sourceMock.expectBlockHashLookup({
        blockNumbers: [620],
        reply: [{blockNumber: 620, blockHash: "0x620a", blockTimestamp: 620}],
      })
      await indexer.getRollbackReadyPromise()
      gate.release()
      await sourceMock.drainPendingItemsQueries()
      await indexer.waitUntilIdle()
      t.expect(await dynamicAddresses(indexer)).toEqual([])
    },
  )

  scenario->Scenario.it(
    "runs the backlog a rollback kept after dropping the run that overlapped it",
    ~sources=[{chain: 1337, methods}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      let gate = ScriptedSource.Gate.make()
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({items: [], latestFetchedBlockNumber: 499}),
        },
      ])
      // One run reads both blocks; the rollback keeps 550 and drops 620.
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 500,
          reply: Respond({
            items: [
              heldRegister(~blockNumber=550, ~gate, [address(1)]),
              heldRegister(~blockNumber=620, ~gate, [address(2)]),
            ],
            latestFetchedBlockNumber: 650,
          }),
        },
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(() => gate.entered.contents > 1, ~message="the contractRegister")
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 651,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 700,
            prevRangeLastBlock: {blockNumber: 650, blockHash: "0x650a"},
          }),
        },
      ])
      // The run ends while the rollback is still finding its depth, so it is
      // dropped, and the rollback keeps 550 in the backlog.
      gate.release()
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(
        () => !indexer.isRegisteringContracts(),
        ~message="the contractRegister run to end",
      )
      await sourceMock.expectBlockHashLookup({
        blockNumbers: [550, 620],
        reply: [
          {blockNumber: 550, blockHash: "0x550", blockTimestamp: 550},
          {blockNumber: 620, blockHash: "0x620a", blockTimestamp: 620},
        ],
      })
      await indexer.getRollbackReadyPromise()
      await sourceMock.drainPendingItemsQueries()
      await sourceMock.expectItemsQueries([
        {partitionId: "0", reply: LeavePending},
        {partitionId: "1", reply: LeavePending},
      ])
      t.expect(
        sourceMock.pendingItemsQueries
        ->Array.filter(query => query.partitionId === "1")
        ->Array.map(query => query->ScriptedSource.addresses->Array.map(Address.toString)),
      ).toEqual([[address(1)->Address.toString]])
    },
  )

  // https://github.com/enviodev/hyperindex/pull/1930
  realtimeScenario->Scenario.it(
    "runs a contractRegister in flight across the switch to realtime once",
    ~sources=[{chain: 1337, methods}],
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      let handlerGate = ScriptedSource.Gate.make()
      let registerGate = ScriptedSource.Gate.make()
      let ranOnBlocks = []
      sourceMock.resolveGetHeightOrThrow(100)
      // The batch at the head holds its handler, so the chain catches up
      // only once it is released.
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [{blockNumber: 100, logIndex: 0, handler: async _ => await handlerGate.wait()}],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      // Real time: the held handler runs off the clock.
      await Scenario.waitUntil(() => handlerGate.entered.contents > 0, ~message="the handler")
      sourceMock.setAutoHeight(101)
      await sourceMock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 101,
                logIndex: 0,
                contractRegister: async _ => {
                  ranOnBlocks->Array.push(101)
                  await registerGate.wait()
                },
              },
            ],
            latestFetchedBlockNumber: 101,
          }),
        },
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(
        () => registerGate.entered.contents > 0,
        ~message="the contractRegister",
      )
      // The batch at the head ends: the indexer catches up and switches to
      // realtime while the contractRegister is still running.
      handlerGate.release()
      await indexer.waitUntilReady()
      registerGate.release()
      await Scenario.waitUntil(
        () => !indexer.isRegisteringContracts(),
        ~message="the contractRegister run to end",
      )
      await indexer.waitUntilIdle()
      t.expect(ranOnBlocks).toEqual([101])
    },
  )

  // https://github.com/enviodev/hyperindex/pull/2005
  realtimeScenario->Scenario.it(
    "runs the events a response added to a block while that block's run was in flight",
    ~sources=[{chain: 1337, methods}],
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      let gate = ScriptedSource.Gate.make()
      let addedEventRuns = ref(0)
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                blockNumber: 550,
                logIndex: 0,
                contractRegister: async args => {
                  let context =
                    args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
                  context.chain["Gravatar"].add(address(1))
                },
              },
            ],
            latestFetchedBlockNumber: 650,
          }),
        },
      ])
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 651,
          reply: Respond({
            items: [heldRegister(~blockNumber=660, ~gate, [address(2)])],
            latestFetchedBlockNumber: 700,
          }),
        },
        {partitionId: "1", fromBlock: 550, reply: LeavePending},
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(() => gate.entered.contents > 0, ~message="the contractRegister")
      // The registered address's partition brings an event at the same block
      // while the run that read it is still out.
      await sourceMock.expectItemsQueries([
        {
          partitionId: "1",
          fromBlock: 550,
          reply: Respond({
            items: [
              {
                blockNumber: 660,
                logIndex: 1,
                srcAddress: address(1)->Address.toString,
                contractRegister: async _ => addedEventRuns := addedEventRuns.contents + 1,
              },
            ],
            latestFetchedBlockNumber: 700,
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      gate.release()
      // Real time: the released contractRegister runs off the clock.
      await Scenario.waitUntil(
        () => !indexer.isRegisteringContracts(),
        ~message="the contractRegister runs to end",
      )
      await indexer.advanceTime(0)
      t.expect(addedEventRuns.contents).toEqual(1)
    },
  )

  // https://github.com/enviodev/hyperindex/pull/1904
  scenario->Scenario.it(
    "plans no query while a rollback is finding its depth",
    ~sources=[{chain: 1337, methods}],
    ~maxAddrInPartition=1,
    async (~t, ~indexer, ~source) => {
      let sourceMock = source(1337)
      let gate = ScriptedSource.Gate.make()
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({items: [], latestFetchedBlockNumber: 499}),
        },
      ])
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 500,
          reply: Respond({
            items: [
              {
                blockNumber: 550,
                logIndex: 0,
                contractRegister: async args => {
                  let context =
                    args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
                  context.chain["Gravatar"].add(address(1))
                },
              },
            ],
            latestFetchedBlockNumber: 650,
          }),
        },
      ])
      // The registration's own partition lags behind from block 550.
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 651,
          reply: Respond({
            items: [heldRegister(~blockNumber=660, ~gate, [address(2)])],
            latestFetchedBlockNumber: 700,
          }),
        },
        {partitionId: "1", fromBlock: 550, reply: LeavePending},
      ])
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(() => gate.entered.contents > 0, ~message="the contractRegister")
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 701,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 750,
            prevRangeLastBlock: {blockNumber: 700, blockHash: "0x700a"},
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      // The run ends while the rollback is still finding its depth, and asks
      // for a fetch as every run does.
      gate.release()
      // Real time: the held contractRegister runs off the clock.
      await Scenario.waitUntil(
        () => !indexer.isRegisteringContracts(),
        ~message="the contractRegister run to end",
      )
      await sourceMock.expectBlockHashLookup({
        blockNumbers: [550, 650, 660],
        reply: [
          {blockNumber: 550, blockHash: "0x550", blockTimestamp: 550},
          {blockNumber: 650, blockHash: "0x650", blockTimestamp: 650},
          {blockNumber: 660, blockHash: "0x660a", blockTimestamp: 660},
        ],
      })
      await indexer.getRollbackReadyPromise()
      await sourceMock.drainPendingItemsQueries()
      await sourceMock.expectItemsQueries([
        {partitionId: "0", reply: LeavePending},
        {partitionId: "1", reply: LeavePending},
      ])
      t.expect(
        sourceMock.pendingItemsQueries->Array.map(query => (query.partitionId, query.fromBlock)),
      ).toEqual([("0", 551), ("1", 652)])
    },
  )

  // https://github.com/enviodev/hyperindex/pull/1904
  wideChainScenario->Scenario.it(
    "registers contracts on a chain whose id is past 32 bits",
    ~sources=[{chain: wideChainId, methods}],
    async (~t, ~indexer as _, ~source) => {
      let sourceMock = source(wideChainId)
      sourceMock.resolveGetHeightOrThrow(2000)
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({items: [], latestFetchedBlockNumber: 499}),
        },
      ])
      await sourceMock.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 500,
          reply: Respond({
            items: [
              {
                blockNumber: 550,
                logIndex: 0,
                contractRegister: async args => {
                  let context =
                    args.context->(Utils.magic: Internal.contractRegisterContext => registerContext)
                  context.chain["Gravatar"].add(address(1))
                },
              },
            ],
            latestFetchedBlockNumber: 650,
          }),
        },
      ])
      await sourceMock.expectItemsQueries([
        {partitionId: "0", reply: LeavePending},
        {partitionId: "1", reply: LeavePending},
      ])
      t.expect(
        sourceMock.pendingItemsQueries
        ->Array.filter(query => query.partitionId === "1")
        ->Array.map(query => query->ScriptedSource.addresses->Array.map(Address.toString)),
      ).toEqual([[address(1)->Address.toString]])
    },
  )
})
