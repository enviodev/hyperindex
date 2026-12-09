open Vitest

// A contractRegister run started before a reorg can end while the rollback is
// executing. Its end kicks the processing loop, which finds the reorg still
// resolving and asks for the rollback again: that pass waits for the running
// one instead of rolling back a second time.
let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: rollback-runs-once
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
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
)

let makeGate = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

// Installed by `mapStorage`, an argument to the test rather than part of its
// body, so the handles live out here where both reach them.
let progressDiffReads = ref(0)
let (progressDiffGate, releaseProgressDiff) = makeGate()

describe("A rollback", () => {
  scenario->Scenario.it(
    "runs once when a contractRegister run ends while it executes",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~reorgThresholdReadyTolerance=0,
    ~mapStorage=storage => {
      ...storage,
      getRollbackProgressDiff: async (~floors) => {
        progressDiffReads := progressDiffReads.contents + 1
        await progressDiffGate
        await storage.getRollbackProgressDiff(~floors)
      },
    },
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await Scenario.enterReorgThreshold(~indexer, ~source=mock)

      let (registerGate, releaseRegister) = makeGate()
      let registerStarted = ref(false)
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 102,
                logIndex: 0,
                contractRegister: async _ => {
                  registerStarted := true
                  await registerGate
                },
              },
            ],
            latestFetchedBlockNumber: 150,
          }),
        },
      ])
      await Scenario.waitUntil(() => registerStarted.contents, ~message="the contractRegister run")

      // The next range reports a different hash for block 150: a reorg.
      await mock.expectItemsQueries([
        {
          fromBlock: 151,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 151,
            prevRangeLastBlock: {blockNumber: 150, blockHash: "0x150a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => mock.getBlockHashesCalls->Utils.Array.notEmpty,
        ~message="the reorg depth lookup",
      )
      mock.resolveGetBlockHashes(
        mock.getBlockHashesCalls
        ->Array.flat
        ->Array.map((blockNumber): BufferPage.observedBlock => {
          blockNumber,
          blockHash: `0x${blockNumber->Int.toString}`,
          blockTimestamp: blockNumber,
        }),
      )
      await Scenario.waitUntil(
        () => progressDiffReads.contents > 0,
        ~message="the rollback to read its progress diff",
      )

      releaseRegister()
      // Settles with the first pass held on its diff read: `waitUntilIdle` would
      // wait for that read to end.
      await indexer.advanceTime(0)
      releaseProgressDiff()
      await indexer.getRollbackReadyPromise()

      t.expect(
        indexer.allLogsAsJson()
        ->Array.filter(line => line->Dict.get("msg") === Some(String("Started rollback on reorg")))
        ->Array.length,
      ).toBe(1)
    },
  )
})
