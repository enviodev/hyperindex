open Vitest

// A batch's write commits while the next batch's handler waits on a getWhere
// load. Committed entries are freed only between batches, so the handler's
// load still finds the index it built.
let scenario = Scenario.make(
  ~configYaml=`
name: free-committed-during-batch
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
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Tally {
  id: ID!
}

type Pool {
  id: ID!
  value: BigInt! @index
}
`,
)

type tally = {id: string}
type pool = {id: string, value: bigint}
type tallyOps = {set: tally => unit}
type poolOps = {getWhere: {"value": {"_eq": bigint}} => promise<array<pool>>}
type handlerContext = {@as("Tally") tally: tallyOps, @as("Pool") pool: poolOps}

let contextOf = (args: Internal.handlerArgs) =>
  args.context->(Utils.magic: Internal.handlerContext => handlerContext)

let makeGate = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

// A statement of another connection waits on the lock the test holds.
let isWaitingOnLock = async (sql, ~pgSchema, ~tableName) => {
  let rows: array<{
    "waiting": bool,
  }> = await sql->Sql.queryForTests(
    `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND relation = '"${pgSchema}"."${tableName}"'::regclass) AS waiting;`,
  )
  rows->Array.some(row => row["waiting"])
}

// Installed by `interceptStorage`, an argument to the test rather than part of its
// body, so the handles live out here where both reach them.
let isWriteHeld = ref(false)
let (writeGate, releaseWrite) = makeGate()

describe("A write committing while a handler waits on a load", () => {
  scenario->Scenario.it(
    "leaves the handler's load its index",
    ~unsupported=Scenario.noClickHouse("holds the load with a Postgres table lock"),
    ~sources=[{chain: 1}],
    ~inMemoryObjectsTarget=1,
    ~interceptStorage=call =>
      switch call {
      | {operation: "writeBatch", phase: #end} if !isWriteHeld.contents =>
        isWriteHeld := true
        writeGate
      | _ => Promise.resolve()
      },
    async (~t, ~indexer, ~source) => {
      let mock = source(1)
      mock.resolveGetHeightOrThrow(300)
      await mock.expectItemsQueries([
        {
          fromBlock: 1,
          reply: Respond({
            items: [
              {
                blockNumber: 5,
                logIndex: 0,
                handler: async args => (args->contextOf).tally.set({id: "first"}),
              },
            ],
            latestFetchedBlockNumber: 100,
          }),
        },
      ])
      await Scenario.waitUntil(() => isWriteHeld.contents, ~message="the first write to land")

      let lock = TestPgSchema.client(~pgSchema=indexer.pgSchema, ~maxConnections=1)
      let observer = TestPgSchema.client(~pgSchema=indexer.pgSchema)
      let _: array<unknown> = await lock->Sql.queryForTests("BEGIN;")
      let _: array<unknown> = await lock->Sql.queryForTests(
        `LOCK TABLE "${indexer.pgSchema}"."Pool" IN ACCESS EXCLUSIVE MODE;`,
      )

      let loaded = ref(None)
      await mock.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [
              {
                blockNumber: 150,
                logIndex: 0,
                preloadHandler: async _ => (),
                handler: async args => {
                  let pools = await (args->contextOf).pool.getWhere({"value": {"_eq": 2n}})
                  loaded := Some(pools)
                },
              },
            ],
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await Scenario.waitUntilAsync(
        () => observer->isWaitingOnLock(~pgSchema=indexer.pgSchema, ~tableName="Pool"),
        ~message="the handler's load to wait on the lock",
      )

      // The first write commits while the load is held.
      releaseWrite()
      await indexer.advanceTime(0)

      let _: array<unknown> = await lock->Sql.queryForTests("COMMIT;")
      let _ = await lock->StorageClient.close
      let _ = await observer->StorageClient.close
      await Scenario.waitUntil(() => loaded.contents->Option.isSome, ~message="the handler's load")

      t.expect(loaded.contents).toEqual(Some([]))
    },
  )
})
