open Vitest

// A batch the database refused never lands, so the run stops there: nothing
// processed after it could be written, and finalizing would mark ready a
// database missing that batch.
let scenario = Scenario.make(
  ~configYaml=`
name: write-failure-stop
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
)

// Installed by `mapStorage`, an argument to the test rather than part of its
// body, so the handles live out here where both reach them.
let writeStarted = ref(false)
let (refuseWrite, releaseRefusal) = {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

describe("A refused batch write", () => {
  let errors = []
  scenario->Scenario.it(
    "stops the indexer: no handler runs for events fetched after it",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow]}],
    ~onError=error => errors->Array.push(error.msg)->ignore,
    ~mapStorage=storage => {
      ...storage,
      writeBatch: (
        ~batch as _,
        ~rollback as _,
        ~checkpoints as _,
        ~config as _,
        ~updatedEffectsCache as _,
        ~updatedEntities as _,
        ~registeredAddresses as _,
        ~deliveries as _,
        ~chainMetaData as _,
        ~onWrite as _,
      ) => {
        writeStarted := true
        refuseWrite->Promise.then(() =>
          Promise.reject(JsError.make("refused")->(Utils.magic: JsError.t => exn))
        )
      },
    },
    async (~t, ~indexer as _, ~source) => {
      let handledBlocks = []
      let handled = (~blockNumber): MockSource.itemMock => {
        blockNumber,
        logIndex: 0,
        handler: async _ => handledBlocks->Array.push(blockNumber)->ignore,
      }
      let mock = source(1)
      mock.resolveGetHeightOrThrow(100)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({items: [handled(~blockNumber=10)], latestFetchedBlockNumber: 50}),
        },
      ])
      await mock.expectItemsQueries([{fromBlock: 51, reply: LeavePending}])
      await Scenario.waitUntil(() => writeStarted.contents, ~message="the batch write")

      releaseRefusal()
      await Scenario.waitUntil(() => errors->Utils.Array.notEmpty, ~message="the write failure")
      await mock.expectItemsQueries([
        {
          fromBlock: 51,
          reply: Respond({items: [handled(~blockNumber=60)], latestFetchedBlockNumber: 100}),
        },
      ])
      // Real time: a handler that would run does so within a few turns.
      await Utils.delay(50)

      t.expect((handledBlocks, errors)).toEqual((
        [10],
        [Some("Failed writing batch to the database")],
      ))
    },
  )
})
