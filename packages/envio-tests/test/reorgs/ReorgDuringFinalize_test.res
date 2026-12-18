open Vitest

// A reorg detected while the backfill's indexes are being built waits for the
// build: the indexer says it is ready once, then rolls back, and what it keeps
// is what a run over the canonical chain alone keeps.
let scenario = Scenario.make(
  ~supervised=false,
  ~unsupported=Scenario.noClickHouse("holds the index build with a Postgres table lock"),
  ~configYaml=`
name: reorg-during-finalize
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

type Held {
  id: ID!
  owner: String! @index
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

let buildingIndexesMessage = "Building database indexes. Indexing is paused until they are ready, which can take a while on a large database."

// A statement of another connection waits on the lock the test holds.
let isWaitingOnLock = async (sql, ~pgSchema, ~tableName) => {
  let rows: array<{
    "waiting": bool,
  }> = await sql->Sql.queryForTests(
    `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND relation = '"${pgSchema}"."${tableName}"'::regclass) AS waiting;`,
  )
  rows->Array.some(row => row["waiting"])
}

describe("A reorg detected while the indexes are built", () => {
  scenario->Scenario.it(
    "says ready once, then rolls back to what the canonical chain holds",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      // The build of the `Held` index waits on this lock, and nothing else of
      // the run touches the table.
      let lock = TestPgSchema.client(~pgSchema=indexer.pgSchema, ~maxConnections=1)
      let _: array<unknown> = await lock->Sql.queryForTests("BEGIN;")
      let _: array<unknown> = await lock->Sql.queryForTests(
        `LOCK TABLE "${indexer.pgSchema}"."Held" IN ACCESS EXCLUSIVE MODE;`,
      )

      await Scenario.enterReorgThreshold(~indexer, ~source)
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [setCounter(~block=200, ~count=1n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      let observer = TestPgSchema.client(~pgSchema=indexer.pgSchema)
      await Scenario.waitUntilAsync(
        () => observer->isWaitingOnLock(~pgSchema=indexer.pgSchema, ~tableName="Held"),
        ~message="the index build to wait on the lock",
      )

      // Block 300 comes back with a different hash while the build waits.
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

      let _: array<unknown> = await lock->Sql.queryForTests("COMMIT;")
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=100,
        ~refetched=[setCounter(~block=250, ~count=5n)],
      )

      let counters: array<counter> = await indexer.query("Counter")
      let history: array<HistoryRow.t<counter>> = await indexer.queryHistory("Counter")
      t.expect((
        indexer.allLogsAsJson()->Array.filterMap(
          line =>
            switch line->Dict.get("msg") {
            | Some(
                String("Started rollback on reorg" | "Ready. Fully indexed for queries.") as msg,
              ) =>
              Some(msg)
            | Some(String(msg)) if msg === buildingIndexesMessage => Some(String(msg))
            | _ => None
            },
        ),
        counters,
        history->Array.map(
          change =>
            switch change {
            | Set({entityId, entity}) => (entityId->EntityId.unsafeToAny, Some(entity.count))
            | Delete({entityId}) => (entityId->EntityId.unsafeToAny, None)
            },
        ),
      )).toEqual((
        [
          String(buildingIndexesMessage),
          String("Ready. Fully indexed for queries."),
          String("Started rollback on reorg"),
        ],
        [{id: "total", count: 5n}],
        [("total", Some(5n))],
      ))
      let _ = await lock->StorageClient.close
      let _ = await observer->StorageClient.close
    },
  )
})
