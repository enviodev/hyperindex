open Vitest

// The FinalizingIndexes phase flushes before it commits `ready_at`. A reorg
// detected during that flush parks a rollback for when processing idles, so
// committing `ready_at` then would make the indexer ready, and switch it to
// realtime, ahead of a rollback that rewinds what it was ready for.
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

let makeGate = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

// Installed by `mapStorage`, an argument to the test rather than part of its
// body, so the handles live out here where both reach them.
let isWriteGateArmed = ref(false)
let heldWrites = ref(0)
let (writeGate, releaseWrites) = makeGate()

describe("Finalizing the backfill", () => {
  scenario->Scenario.it(
    "waits for a rollback whose reorg was detected during its flush",
    ~sources=[{chain: 1, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~reorgThresholdReadyTolerance=0,
    ~mapStorage=storage => {
      ...storage,
      writeBatch: async (
        ~batch,
        ~rollback,
        ~checkpoints,
        ~config,
        ~updatedEffectsCache,
        ~updatedEntities,
        ~registeredAddresses,
        ~chainMetaData,
        ~onWrite,
      ) => {
        if isWriteGateArmed.contents {
          heldWrites := heldWrites.contents + 1
          await writeGate
        }
        await storage.writeBatch(
          ~batch,
          ~rollback,
          ~checkpoints,
          ~config,
          ~updatedEntities,
          ~registeredAddresses,
          ~updatedEffectsCache,
          ~chainMetaData,
          ~onWrite,
        )
      },
    },
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      await Scenario.enterReorgThreshold(~indexer, ~source=mock)

      // The batch to the head catches the chain up, and its write holds the
      // FinalizingIndexes flush.
      isWriteGateArmed := true
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=200, ~count=1n), setCounter(~block=280, ~count=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await Scenario.waitUntil(() =>
        heldWrites.contents > 0 &&
          indexer.allLogsAsJson()->Array.some(
            line =>
              switch line->Dict.get("msg") {
              | Some(String(msg)) => msg->String.startsWith("Building database indexes.")
              | _ => false
              },
          )
      , ~message="the FinalizingIndexes flush")

      // The next head's range reports a different hash for block 300: a reorg
      // while the flush is held.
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
      isWriteGateArmed := false
      releaseWrites()

      // Blocks above 250 are orphaned, so the rollback goes back to block 200,
      // the last one the chain scanned below them: the block-280 write rolls
      // back.
      mock.resolveGetBlockHashes(
        mock.getBlockHashesCalls
        ->Array.flat
        ->Array.map((blockNumber): BufferPage.observedBlock => {
          blockNumber,
          blockHash: blockNumber <= 250
            ? `0x${blockNumber->Int.toString}`
            : `0x${blockNumber->Int.toString}a`,
          blockTimestamp: blockNumber,
        }),
      )
      await indexer.getRollbackReadyPromise()
      // Nothing is ready while the rolled back blocks are still to be indexed.
      await mock.expectItemsQueries([{fromBlock: 201, reply: LeavePending}])
      await indexer.waitUntilIdle()
      let logs = () =>
        indexer.allLogsAsJson()->Array.filterMap(line =>
          switch line->Dict.get("msg") {
          | Some(String(
              ("Started rollback on reorg" | "Ready. Fully indexed for queries.") as msg,
            )) =>
            Some(msg)
          | _ => None
          }
        )
      let logsBeforeRefetch = logs()

      // The new chain holds a block-290 write instead.
      mock.pendingItemsQueries->Array.forEach(query =>
        (query->MockSource.control).respond({
          items: [setCounter(~block=290, ~count=3n)],
          latestFetchedBlockNumber: 301,
        })
      )
      await indexer.waitUntilIdle()

      let counters: array<counter> = await indexer.query("Counter")
      t.expect({
        "logsBeforeRefetch": logsBeforeRefetch,
        "logs": logs(),
        "isReady": (await indexer.queryChains())->Array.map(chain => chain.readyAt->Option.isSome),
        "counters": counters,
      }).toEqual({
        "logsBeforeRefetch": ["Started rollback on reorg"],
        "logs": ["Started rollback on reorg", "Ready. Fully indexed for queries."],
        "isReady": [true],
        "counters": [{id: "total", count: 3n}],
      })
    },
  )
})
