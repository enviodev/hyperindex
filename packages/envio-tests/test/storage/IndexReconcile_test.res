open Vitest

let configYaml = `
name: index-reconcile
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
`

let shapesPostgresEntityTable: array<Scenario.unsupported> = [
  {
    backend: #clickhouse,
    reason: "shapes a Postgres entity table before the indexer reconciles its indexes, and the ClickHouse leg has none",
  },
]

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml,
  ~schema=`
type A {
  id: ID!
  b: B! @index
}

type B {
  id: ID!
  a: [A!]! @derivedFrom(field: "b")
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async ({ context }) => {
  await context.A.getWhere({ b_id: { _eq: "b" } });
  context.A.set({ id: "1", b_id: "b" });
});
`,
)

// Entity names are capped at 63 characters by codegen, so nothing the indexer
// creates should ever be truncated by Postgres.
let longName = `Entity${"x"->String.repeat(57)}`
let longNameScenario = Scenario.make(
  ~supervised=false,
  ~configYaml,
  ~schema=`
type ${longName} {
  id: ID!
  owner: String! @index
}
`,
)

let tripleScenario = Scenario.make(
  ~supervised=false,
  ~unsupported=shapesPostgresEntityTable,
  ~configYaml,
  ~schema=`
type Triple {
  id: ID!
  first: String! @index
  second: String! @index
  third: String! @index
}
`,
)

let aBIdName = "A_b_id_556h9mdu8a"

let indexesOn = async (sql, ~pgSchema, ~tableName) =>
  (await sql->PgCatalog.indexes(~pgSchema))->Array.filter(index =>
    index.tableName === tableName && !index.isUnique
  )

// What the storage told the operator about its indexes, with build timings
// left out.
let storageMessages = (indexer: IndexerRunner.t) =>
  indexer.infoAndAboveLogs()
  ->Array.filter(entry => entry.params->Dict.get("storage") === Some(JSON.String("postgres")))
  ->Array.map(entry => entry.msg->String.replaceRegExp(/[0-9.]+s\b/g, "Ns"))

let describeIndex = (index: PgCatalog.index) => (
  index.name,
  index.columns,
  index.isValid,
  index.isPartial,
)

let fetchToHead: ScriptedSource.expectedItemsQuery = {
  partitionId: "0",
  fromBlock: 1,
  reply: Respond({items: [], latestFetchedBlockNumber: 100}),
}

let restartToReady = async (indexer: IndexerRunner.t, ~source: ScriptedSource.t) => {
  source.setAutoHeight(100)
  let restarted = await indexer.restart()
  await source.expectItemsQueries([fetchToHead])
  await restarted.waitUntilReady()
  restarted
}

let shape = async (sql, ~pgSchema, statement) => {
  let _ = await sql->Sql.queryForTests(statement(pgSchema))
}

let readyAt = async (indexer: IndexerRunner.t) =>
  (await indexer.queryChains())->Array.map(chain => chain.readyAt->Option.isSome)

describe("Indexes on a database that already holds some", () => {
  // A WHERE clause covers only the rows inside its predicate, so it can't
  // answer the unrestricted lookups a filter makes.
  scenario->Scenario.it(
    "build a full index beside a partial one",
    ~unsupported=shapesPostgresEntityTable,
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      await indexer.usePostgresSql(
        async sql =>
          await sql->shape(
            ~pgSchema=indexer.pgSchema,
            pgSchema =>
              `CREATE INDEX "A_b_id" ON "${pgSchema}"."A"("b_id") WHERE "b_id" IS NOT NULL;`,
          ),
      )
      let restarted = await indexer->restartToReady(~source=source(1337))

      await restarted.usePostgresSql(
        async sql =>
          t.expect(
            (await sql->indexesOn(~pgSchema=restarted.pgSchema, ~tableName="A"))->Array.map(
              describeIndex,
            ),
          ).toEqual([("A_b_id", ["b_id"], true, true), (aBIdName, ["b_id"], true, false)]),
      )
    },
  )

  // Same identity under an older name: matching on what an index covers keeps
  // it instead of building a duplicate.
  scenario->Scenario.it(
    "keep a usable index the indexer didn't name",
    ~unsupported=shapesPostgresEntityTable,
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      await indexer.usePostgresSql(
        async sql =>
          await sql->shape(
            ~pgSchema=indexer.pgSchema,
            pgSchema => `CREATE INDEX "A_b_id" ON "${pgSchema}"."A"("b_id");`,
          ),
      )
      let restarted = await indexer->restartToReady(~source=source(1337))

      await restarted.usePostgresSql(
        async sql =>
          t.expect(
            (await sql->indexesOn(~pgSchema=restarted.pgSchema, ~tableName="A"))->Array.map(
              describeIndex,
            ),
          ).toEqual([("A_b_id", ["b_id"], true, false)]),
      )
    },
  )

  // A `CREATE UNIQUE INDEX CONCURRENTLY` that fails on duplicate data leaves an
  // invalid index holding its name. The planner can't use it, so it must never
  // count as coverage.
  scenario->Scenario.it(
    "build a usable index beside one a failed build left invalid",
    ~unsupported=shapesPostgresEntityTable,
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      await indexer.usePostgresSql(
        async sql => {
          let pgSchema = indexer.pgSchema
          await sql->shape(
            ~pgSchema,
            pgSchema =>
              `INSERT INTO "${pgSchema}"."A" ("id", "b_id") VALUES ('1', 'dup'), ('2', 'dup');`,
          )
          let failed = switch await sql->Sql.queryForTests(
            `CREATE UNIQUE INDEX CONCURRENTLY "A_b_id" ON "${pgSchema}"."A"("b_id");`,
          ) {
          | _ => false
          | exception _ => true
          }
          let _ = await indexer->restartToReady(~source=source(1337))

          t.expect((
            failed,
            (await sql->PgCatalog.indexes(~pgSchema))
            ->Array.filter(index => index.tableName === "A" && index.columns == ["b_id"])
            ->Array.map(index => (index.name, index.isValid)),
          )).toEqual((true, [("A_b_id", false), (aBIdName, true)]))
        },
      )
    },
  )

  // A second finalization has to recognise what the first one built. Had the
  // stored name and the one matched on drifted, it would build another.
  longNameScenario->Scenario.it(
    "recognise what they built on a table at the identifier limit",
    ~unsupported=[
      {
        backend: #clickhouse,
        reason: "clears envio_chains' ready_at with Postgres SQL, which a run keeping no entity in Postgres skips",
      },
    ],
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([fetchToHead])
      await indexer.waitUntilReady()
      let built = ref([])
      await indexer.usePostgresSql(
        async sql =>
          built := (await sql->indexesOn(~pgSchema=indexer.pgSchema, ~tableName=longName)),
      )

      // Unstamped, the restart finalizes again rather than resuming ready.
      // Stopped first: its last flush carries the stamp it already holds.
      await indexer.stop()
      await indexer.queryInternalTables(
        `UPDATE "${indexer.pgSchema}"."envio_chains" SET "ready_at" = NULL;`,
      )
      source.setAutoHeight(100)
      let restarted = await indexer.restart()
      await restarted.waitUntilReady()

      t.expect(await restarted->readyAt).toEqual([true])
      await restarted.usePostgresSql(
        async sql =>
          t.expect((
            built.contents->Array.map(index => (index.columns, index.isValid)),
            (await sql->indexesOn(~pgSchema=restarted.pgSchema, ~tableName=longName))->Array.map(
              index => index.name,
            ),
            restarted->storageMessages,
          )).toEqual((
            [(["owner"], true)],
            built.contents->Array.map(index => index.name),
            [
              `Creating the 1 remaining schema indexes before the indexer reports ready. Writes are paused until they are committed. This can take a long time on a large database.`,
              `Committed 1 schema indexes and the ready timestamp in Ns.`,
              `All 1 schema indexes are already in place. Marking the indexer ready.`,
            ],
          )),
      )
    },
  )

  // A getWhere on the column the schema indexes builds that index before the
  // indexer is ready; finalizing then has nothing left to build for it.
  scenario->Scenario.it(
    "reuse the index a getWhere already built for a declared one",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      source.resolveGetHeightOrThrow(100)
      await source.expectItemsQueries([
        {
          partitionId: "0",
          fromBlock: 1,
          reply: Respond({
            items: [{event: "Gravatar.TestEvent", blockNumber: 10, logIndex: 0}],
            latestFetchedBlockNumber: 10,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      let beforeReady = ref([])
      await indexer.usePostgresSql(
        async sql =>
          beforeReady := (await sql->indexesOn(~pgSchema=indexer.pgSchema, ~tableName="A")),
      )
      await source.expectItemsQueries([
        {fromBlock: 11, reply: Respond({items: [], latestFetchedBlockNumber: 100})},
      ])
      await indexer.waitUntilReady()

      t.expect(await indexer->readyAt).toEqual([true])
      // The name is the same either way, so the logs are what tell a reuse from
      // a create that lost to the index already there.
      await indexer.usePostgresSql(
        async sql =>
          t.expect((
            beforeReady.contents->Array.map(index => index.name),
            (await sql->indexesOn(~pgSchema=indexer.pgSchema, ~tableName="A"))->Array.map(
              index => index.name,
            ),
            indexer->storageMessages,
          )).toEqual((
            [aBIdName],
            [aBIdName],
            [
              `Creating index "${aBIdName}" to serve a getWhere query on "A". Writes to the table are paused until it completes. This can take a long time on a large database.`,
              `Index "${aBIdName}" is ready after Ns. Resuming indexing.`,
              `All 1 schema indexes are already in place. Marking the indexer ready.`,
            ],
          )),
      )
    },
  )

  // Each build needs a SHARE lock on the table, so a writer's lock holds every
  // one the indexer starts, and the locks waited for count them.
  tripleScenario->Scenario.it(
    "are built two at a time, also on one table",
    ~sources=[{chain: 1337}],
    async (~t, ~indexer, ~source) => {
      await indexer.usePostgresSql(
        async sql => {
          let pgSchema = indexer.pgSchema
          await sql->shape(
            ~pgSchema,
            pgSchema =>
              `CREATE FUNCTION "${pgSchema}".most_builds_at_once() RETURNS int LANGUAGE plpgsql AS $$
             DECLARE
               waiting int;
               most int := 0;
               left_to_look int := 1000;
             BEGIN
               LOCK TABLE "${pgSchema}"."Triple" IN ROW EXCLUSIVE MODE;
               WHILE left_to_look > 0 LOOP
                 PERFORM pg_sleep(0.01);
                 SELECT count(*) INTO waiting FROM pg_locks
                 WHERE relation = '"${pgSchema}"."Triple"'::regclass AND mode = 'ShareLock' AND NOT granted;
                 -- Leaves another build half a second to join the ones waiting.
                 IF waiting > most THEN
                   most := waiting;
                   left_to_look := 50;
                 END IF;
                 left_to_look := left_to_look - 1;
               END LOOP;
               RETURN most;
             END $$;`,
          )
          let mostAtOnce =
            sql->Sql.queryForTests(`SELECT "${pgSchema}".most_builds_at_once() AS most;`)
          let restarted = await indexer->restartToReady(~source=source(1337))

          t.expect((
            await mostAtOnce,
            (await sql->indexesOn(~pgSchema, ~tableName="Triple"))->Array.map(
              index => (index.columns, index.isValid),
            ),
            await restarted->readyAt,
          )).toEqual((
            [{"most": 2}]->(Utils.magic: array<{"most": int}> => 'rows),
            [(["first"], true), (["second"], true), (["third"], true)],
            [true],
          ))
        },
      )
    },
  )

  // A btree refuses a key past a third of a page, so one oversized value fails
  // the second build for real. What was built beside it stays, nothing is
  // marked ready, and the next start owes only the rest. Whether the third one
  // starts before the second fails is a race, so it isn't looked at.
  let failure = ref(None)
  tripleScenario->Scenario.it(
    "keep what they built when another one fails, and finish on the next start",
    ~sources=[{chain: 1337}],
    ~onError=errHandler => failure := Some(errHandler),
    async (~t, ~indexer, ~source) => {
      let source = source(1337)
      await indexer.usePostgresSql(async sql => {
        let pgSchema = indexer.pgSchema
        await sql->shape(
          ~pgSchema,
          pgSchema =>
            `INSERT INTO "${pgSchema}"."Triple" ("id", "first", "second", "third")
           SELECT '1', 'a', string_agg(md5(i::text), ''), 'c' FROM generate_series(1, 1000) i;`,
        )
        source.setAutoHeight(100)
        let restarted = await indexer.restart()
        await source.expectItemsQueries([fetchToHead])
        await Scenario.waitUntil(
          () => failure.contents->Option.isSome,
          ~message="the second index build to fail",
        )
        let afterFailure = (
          (await sql->indexesOn(~pgSchema, ~tableName="Triple"))
          ->Array.map(index => index.columns)
          ->Array.filter(columns => columns != ["third"]),
          await restarted->readyAt,
        )

        await sql->shape(~pgSchema, pgSchema => `UPDATE "${pgSchema}"."Triple" SET "second" = 'b';`)
        // Progress already sits at the head, so the restart has nothing left to
        // fetch and goes straight back to building.
        let finished = await restarted.restart()
        await finished.waitUntilReady()

        t.expect((
          afterFailure,
          (
            (await sql->indexesOn(~pgSchema, ~tableName="Triple"))->Array.map(
              index => index.columns,
            ),
            await finished->readyAt,
          ),
        )).toEqual((([["first"]], [false]), ([["first"], ["second"], ["third"]], [true])))
      })
    },
  )
})
