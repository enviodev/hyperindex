open Vitest

// A second reorg detected while the first batch after a rollback is still in
// its handlers gives back what the first rollback took from every chain's
// events counter, though that batch then writes the first rollback. A chain
// the batch didn't progress keeps the events the rollback had removed.

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: reorg-mid-batch-counter
rollback_on_reorg: true
contracts:
  - name: Gravatar
    events:
      - event: "TestEvent()"
chains:
  - id: 100
    rpc:
      url: https://rpc100.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
  - id: 1337
    rpc:
      url: https://rpc1337.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
`,
  ~schema=`
type SimpleEntity {
  id: ID!
  value: String!
}
`,
)

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

type simpleEntity = {id: string, value: string}
type simpleEntityOps = {set: simpleEntity => unit}
type handlerContext = {@as("SimpleEntity") simpleEntity: simpleEntityOps}
let asContext = (context: Internal.handlerContext) =>
  context->(Utils.magic: Internal.handlerContext => handlerContext)

let setEntity = (~id): ScriptedSource.scriptedHandler =>
  async args => (args.context->asContext).simpleEntity.set({id, value: id})

let eventCounts = async (indexer: IndexerRunner.t) =>
  (await indexer.metric("envio_progress_events"))
  ->Array.map(m => (m.labels->Dict.get("chainId")->Option.getOr(""), m.value))
  ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b))

describe("A reorg detected while the batch after a rollback is in its handlers", () => {
  scenario->Scenario.it(
    "leaves a chain that batch didn't progress with the events count the first rollback gave it",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source100 = source(100)
      let source1337 = source(1337)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=source1337),
        Scenario.enterReorgThreshold(~indexer, ~source=source100),
      ))

      await source100.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {blockNumber: 102, logIndex: 0, handler: setEntity(~id="a")},
              {blockNumber: 103, logIndex: 0, handler: setEntity(~id="b")},
            ],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await source100.expectItemsQueries([
        {fromBlock: 104, reply: Respond({items: [], latestFetchedBlockNumber: 300})},
      ])
      await source1337.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [{blockNumber: 102, logIndex: 0, handler: setEntity(~id="c")}],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect(await eventCounts(indexer), ~message="before any reorg").toEqual([
        ("100", "2"),
        ("1337", "1"),
      ])

      // First reorg, on chain 1337: every chain goes back to block 100.
      await source1337.expectItemsQueries([
        {
          fromBlock: 104,
          reply: Respond({
            items: [],
            prevRangeLastBlock: {blockNumber: 103, blockHash: "0x103a"},
          }),
        },
      ])
      await source1337.expectBlockHashLookup({
        blockNumbers: [102],
        reply: [{blockNumber: 102, blockHash: "0x102a", blockTimestamp: 102}],
      })
      await indexer.getRollbackReadyPromise()
      t.expect(await eventCounts(indexer), ~message="after the first rollback").toEqual([
        ("100", "0"),
        ("1337", "0"),
      ])

      // The first batch after it holds chain 1337's block 101 alone, and stays
      // in its handler.
      let releaseHandler = ref(() => ())
      let handlerGate = Promise.make((resolve, _) => releaseHandler := (() => resolve()))
      let handlerStarted = ref(false)
      await source1337.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 101,
                logIndex: 0,
                handler: async args => {
                  handlerStarted := true
                  (args.context->asContext).simpleEntity.set({id: "d", value: "d"})
                  await handlerGate
                },
              },
            ],
            latestFetchedBlockNumber: 101,
            latestFetchedBlockHash: "0x0101",
          }),
        },
      ])
      await Scenario.waitUntil(
        () => handlerStarted.contents,
        ~message="the block-101 batch to reach its handler",
      )

      // Second reorg on chain 1337, mid-batch.
      let reorgsBefore = source1337.reorgCallCount()
      await source1337.expectItemsQueries([
        {
          fromBlock: 102,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 102,
            prevRangeLastBlock: {blockNumber: 101, blockHash: "0x101a"},
          }),
        },
      ])
      await Scenario.waitUntil(
        () => source1337.reorgCallCount() > reorgsBefore,
        ~message="the second rollback's depth search to start",
      )
      releaseHandler.contents()
      await indexer.getRollbackReadyPromise()

      // Chain 100 has processed nothing since the first rollback took its two
      // events, and chain 1337's block 101 was rolled back again.
      t.expect(await eventCounts(indexer), ~message="after the second rollback").toEqual([
        ("100", "0"),
        ("1337", "0"),
      ])
    },
  )
})
