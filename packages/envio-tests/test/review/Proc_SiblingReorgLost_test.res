open Vitest

// Under one checkpoint sequence (the default, cross-chain entities) a reorg on
// one chain takes its sibling back too: to one block below the sibling's first
// rolled-back checkpoint. That block was never scanned, so the sibling holds
// no hash for it, and the hash of the block it had fetched up to is dropped
// with the checkpoint. A reorg of the sibling's own that it had not yet
// noticed is then never detected: the new chain's events between its fork and
// the block the sibling went back to are never fetched.

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: sibling-reorg-lost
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

let ids = async (indexer: IndexerRunner.t) => {
  let rows: array<simpleEntity> = await indexer.query("SimpleEntity")
  rows->Array.map(row => row.id)->Array.toSorted(String.compare)
}

describe("A sibling taken back by another chain's reorg", () => {
  scenario->Scenario.it(
    "still indexes the events of its own reorg that it had not noticed yet",
    ~sources=[{chain: 100, methods}, {chain: 1337, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let sibling = source(100)
      let reorged = source(1337)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=reorged),
        Scenario.enterReorgThreshold(~indexer, ~source=sibling),
      ))

      // Checkpoints, in the order they are written: sibling 102, chain 1337
      // 103, sibling 110 (the end of an empty range), chain 1337 105 and 110.
      await sibling.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [{blockNumber: 102, logIndex: 0, handler: setEntity(~id="sibling-102")}],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await reorged.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [{blockNumber: 103, logIndex: 0, handler: setEntity(~id="reorged-103")}],
            latestFetchedBlockNumber: 103,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await sibling.expectItemsQueries([
        {fromBlock: 103, reply: Respond({items: [], latestFetchedBlockNumber: 110})},
      ])
      await indexer.getBatchWritePromise()
      await reorged.expectItemsQueries([
        {
          fromBlock: 104,
          reply: Respond({
            items: [{blockNumber: 105, logIndex: 0, handler: setEntity(~id="reorged-105-old")}],
            latestFetchedBlockNumber: 110,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      t.expect(await ids(indexer), ~message="before any reorg").toEqual([
        "reorged-103",
        "reorged-105-old",
        "sibling-102",
      ])

      // The sibling's chain forks at block 106: its blocks 106 to 110 are
      // replaced, and the new block 108 has an event. The sibling would notice
      // with its next response, whose parent hash no longer matches block 110.
      // Before that response, chain 1337 reorgs back to block 103.
      await reorged.expectItemsQueries([
        {
          fromBlock: 111,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 111,
            prevRangeLastBlock: {blockNumber: 110, blockHash: "0x110a"},
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      let newSiblingItems: array<ScriptedSource.itemMock> = [
        {blockNumber: 108, logIndex: 0, handler: setEntity(~id="sibling-108-new")},
      ]
      let newReorgedItems: array<ScriptedSource.itemMock> = [
        {blockNumber: 105, logIndex: 0, handler: setEntity(~id="reorged-105-new")},
      ]
      // Both sources answer from their new chains until the indexer stops
      // asking: hashes above each fork read as re-orged, and every query gets
      // the new chain's items of its range.
      let answer = (
        source: ScriptedSource.t,
        ~validUpTo,
        ~items: array<ScriptedSource.itemMock>,
      ) => {
        if source.getBlockHashesCalls->Utils.Array.notEmpty {
          let requested = source.getBlockHashesCalls->Array.copy
          source.resolveGetBlockHashes(
            requested
            ->Array.flat
            ->Array.map(
              (blockNumber): ScriptedSource.blockData => {
                blockNumber,
                blockHash: blockNumber <= validUpTo
                  ? `0x${blockNumber->Int.toString}`
                  : `0x${blockNumber->Int.toString}a`,
                blockTimestamp: blockNumber,
              },
            ),
          )
          source.getBlockHashesCalls->Utils.Array.clearInPlace
        }
        source.pendingItemsQueries
        ->Array.filter(query => query.fromBlock <= 111)
        ->Array.forEach(
          query =>
            (query->ScriptedSource.control).respond({
              items: items->Array.filter(item => item.blockNumber >= query.fromBlock),
              latestFetchedBlockNumber: 111,
              // The parent of the first block asked for, on the new chain.
              prevRangeLastBlock: {
                blockNumber: query.fromBlock - 1,
                blockHash: query.fromBlock - 1 <= validUpTo
                  ? `0x${(query.fromBlock - 1)->Int.toString}`
                  : `0x${(query.fromBlock - 1)->Int.toString}a`,
              },
            }),
        )
      }
      let isDone = ref(false)
      let waves = ref(0)
      while !isDone.contents && waves.contents < 50 {
        waves := waves.contents + 1
        answer(reorged, ~validUpTo=103, ~items=newReorgedItems)
        answer(sibling, ~validUpTo=105, ~items=newSiblingItems)
        await indexer.waitUntilIdle()
        isDone :=
          !indexer.isResolvingReorg() &&
          [reorged, sibling]->Array.every(
            source =>
              source.getBlockHashesCalls->Utils.Array.isEmpty &&
                !(source.pendingItemsQueries->Array.some(query => query.fromBlock <= 111)),
          )
      }

      t.expect(
        await ids(indexer),
        ~message="both chains hold their new chain's events once everything is fetched to block 111",
      ).toEqual(["reorged-103", "reorged-105-new", "sibling-102", "sibling-108-new"])
    },
  )
})
