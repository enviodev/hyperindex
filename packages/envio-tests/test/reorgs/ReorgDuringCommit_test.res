open Vitest

// A reorg detected while a batch's commit is held waits for the commit: the
// batch lands, then the rollback takes it back. A second reorg before the next
// batch rolls back once more, deeper, and what the indexer keeps is what a run
// over the canonical chain alone keeps.
let scenario = Scenario.make(
  ~supervised=false,
  ~unsupported=Scenario.noClickHouse("holds the commit with a Postgres table lock"),
  ~configYaml=`
name: reorg-during-commit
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

let setCounter = (~block, ~count): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: block,
  logIndex: 0,
  params: dict{"value": count->toUnknown},
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// A statement of another connection waits on the lock the test holds.
let isWaitingOnLock = async (sql, ~pgSchema, ~tableName) => {
  let rows: array<{
    "waiting": bool,
  }> = await sql->Sql.queryForTests(
    `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND relation = '"${pgSchema}"."${tableName}"'::regclass) AS waiting;`,
  )
  rows->Array.some(row => row["waiting"])
}

let historyValues = (history: array<HistoryRow.t<counter>>) =>
  history->Array.map(change =>
    switch change {
    | Set({entityId, entity}) => (entityId->EntityId.unsafeToAny, Some(entity.count))
    | Delete({entityId}) => (entityId->EntityId.unsafeToAny, None)
    }
  )

// Indexes blocks 101 to 300 with the commit held by a lock on `Counter`, then
// reorgs block 300 while it is held. Answers the depth lookup with blocks up
// to `validUpTo` valid, and lets the commit go.
let reorgWhileCommitHeld = async (
  ~indexer: IndexerRunner.t,
  ~source: ScriptedSource.t,
  ~validUpTo,
) => {
  // Below the threshold, so no rollback reaches it.
  await Scenario.resolveInitialHeight(~source, ~head=300)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      toBlock: Bounded(100),
      reply: Respond({items: [setCounter(~block=50, ~count=1n)]}),
    },
  ])
  await indexer.getBatchWritePromise()

  let lock = TestPgSchema.client(~pgSchema=indexer.pgSchema, ~maxConnections=1)
  let observer = TestPgSchema.client(~pgSchema=indexer.pgSchema)
  let _: array<unknown> = await lock->Sql.queryForTests("BEGIN;")
  let _: array<unknown> = await lock->Sql.queryForTests(
    `LOCK TABLE "${indexer.pgSchema}"."Counter" IN ACCESS EXCLUSIVE MODE;`,
  )
  await source.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({
        items: [setCounter(~block=150, ~count=2n), setCounter(~block=200, ~count=3n)],
        latestFetchedBlockNumber: 300,
      }),
    },
  ])
  await Scenario.waitUntilAsync(
    () => observer->isWaitingOnLock(~pgSchema=indexer.pgSchema, ~tableName="Counter"),
    ~message="the batch commit to wait on the lock",
  )

  source.resolveGetHeightOrThrow(301)
  await source.expectItemsQueries([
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
    () => source.getBlockHashesCalls->Utils.Array.notEmpty,
    ~message="the reorg depth lookup",
  )
  source.resolveGetBlockHashes(
    source.getBlockHashesCalls
    ->Array.flat
    ->Array.map((blockNumber): ScriptedSource.blockData => {
      blockNumber,
      blockHash: blockNumber <= validUpTo
        ? `0x${blockNumber->Int.toString}`
        : `0x${blockNumber->Int.toString}a`,
      blockTimestamp: blockNumber,
    }),
  )
  source.getBlockHashesCalls->Utils.Array.clearInPlace

  let _: array<unknown> = await lock->Sql.queryForTests("COMMIT;")
  let _ = await lock->StorageClient.close
  let _ = await observer->StorageClient.close
}

let rollbackMessages = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch line->Dict.get("msg") {
    | Some(String("Started rollback on reorg") as msg) => Some(msg)
    | _ => None
    }
  )

describe("A reorg detected while a batch commit is held", () => {
  scenario->Scenario.it(
    "lets the commit land, then rolls back to what the canonical chain holds",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await reorgWhileCommitHeld(~indexer, ~source, ~validUpTo=150)
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=150,
        ~refetched=[setCounter(~block=250, ~count=5n)],
      )

      let counters: array<counter> = await indexer.query("Counter")
      let history: array<HistoryRow.t<counter>> = await indexer.queryHistory("Counter")
      t.expect((rollbackMessages(indexer), counters, history->historyValues)).toEqual((
        [String("Started rollback on reorg")],
        [{id: "total", count: 5n}],
        [("total", Some(1n)), ("total", Some(2n)), ("total", Some(5n))],
      ))
    },
  )

  scenario->Scenario.it(
    "merges a second reorg before the next batch into the rollback that batch writes",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await reorgWhileCommitHeld(~indexer, ~source, ~validUpTo=150)
      await indexer.getRollbackReadyPromise()

      // The refetch after block 150 finds block 150 itself orphaned: a second
      // reorg before any batch has carried the first rollback's write.
      await source.expectItemsQueries([
        {
          fromBlock: 151,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
            prevRangeLastBlock: {blockNumber: 150, blockHash: "0x150a"},
          }),
        },
      ])
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=100,
        ~refetched=[setCounter(~block=120, ~count=7n)],
      )

      let counters: array<counter> = await indexer.query("Counter")
      let history: array<HistoryRow.t<counter>> = await indexer.queryHistory("Counter")
      t.expect((rollbackMessages(indexer), counters, history->historyValues)).toEqual((
        [String("Started rollback on reorg"), String("Started rollback on reorg")],
        [{id: "total", count: 7n}],
        [("total", Some(1n)), ("total", Some(7n))],
      ))
    },
  )
})
