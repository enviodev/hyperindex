open Vitest

// A batch that takes the chain to its head can finish while a reorg detected
// under it is resolving. It catches nothing up: the rollback rewinds it, so the
// indexer is ready only once the rolled back blocks are indexed again.
let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: ready-after-rollback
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

describe("A batch finished while a reorg resolves", () => {
  scenario->Scenario.it(
    "doesn't make the indexer ready before the rolled back blocks are indexed again",
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let mock = source(1337)
      await Scenario.enterReorgThreshold(~indexer, ~source=mock)

      let release = ref(() => ())
      let handlerGate = Promise.make((resolve, _) => release := resolve)
      let handlerStarted = ref(false)
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 200,
                logIndex: 0,
                handler: async _ => {
                  handlerStarted := true
                  await handlerGate
                },
              },
            ],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await Scenario.waitUntil(() => handlerStarted.contents, ~message="the batch to the head")

      // The next head's range reports a different hash for block 300: a reorg
      // under the batch still running.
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
      // Blocks above 250 are orphaned, so the rollback goes back to block 200,
      // the last one the chain scanned below them.
      mock.resolveGetBlockHashes(
        mock.getBlockHashesCalls
        ->Array.flat
        ->Array.map(
          (blockNumber): BufferPage.observedBlock => {
            blockNumber,
            blockHash: blockNumber <= 250
              ? `0x${blockNumber->Int.toString}`
              : `0x${blockNumber->Int.toString}a`,
            blockTimestamp: blockNumber,
          },
        ),
      )
      release.contents()
      await indexer.getRollbackReadyPromise()
      // The rolled back blocks are fetched again, and not answered yet.
      await mock.expectItemsQueries([{fromBlock: 201, reply: LeavePending}])
      await indexer.waitUntilIdle()

      t.expect(
        indexer.allLogsAsJson()->Array.filterMap(
          line =>
            switch line->Dict.get("msg") {
            | Some(
                String("Started rollback on reorg" | "Ready. Fully indexed for queries.") as msg,
              ) =>
              Some(msg)
            | _ => None
            },
        ),
      ).toEqual([String("Started rollback on reorg")])
    },
  )
})
