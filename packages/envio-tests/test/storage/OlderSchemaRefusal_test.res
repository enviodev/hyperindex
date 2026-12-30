open Vitest

// A schema whose addresses are keyed without the contract mapping was written
// by an older envio. Restarting onto it has to refuse with the error that says
// so, not fail on a missing table halfway through the resume.

let scenario = Scenario.make(
  ~configYaml=`
name: older-schema-refusal
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent()"
      - name: NftFactory
        events:
          - event: "TestEvent()"
`,
  ~schema=`
type Tally {
  id: ID!
}
`,
)

let expectOlderVersionRefusal = async (
  ~t: Vitest.testContext,
  ~indexer: IndexerRunner.t,
  alter,
) => {
  await indexer.usePostgresSql(async sql => {
    let _ = await sql->Sql.queryForTests(alter(indexer.pgSchema))
  })

  let message = switch await indexer.restart() {
  | _ => "the restart to fail, but it succeeded"
  | exception JsExn(error) => error->JsExn.message->Option.getOr("")
  }

  t.expect(
    message->String.includes("storage was initialized by an older envio version"),
    ~message,
  ).toBe(true)
}

describe("Restarting onto a schema an older envio wrote", () => {
  scenario->Scenario.it(
    "refuses, naming the older envio version",
    ~unsupported=[
      {
        backend: #clickhouse,
        reason: "drops envio_contracts with Postgres SQL, which a run keeping no entity in Postgres skips",
      },
    ],
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source as _) =>
      await expectOlderVersionRefusal(
        ~t,
        ~indexer,
        pgSchema => `DROP TABLE "${pgSchema}"."envio_contracts";`,
      ),
  )

  // An older envio kept no instance to pair its Postgres with the ClickHouse
  // beside it, which says nothing about either being another deployment's.
  scenario->Scenario.it(
    "refuses one with no instance pairing it with ClickHouse, naming the older envio version",
    ~unsupported=[
      {backend: #postgres, reason: "pairs Postgres with a ClickHouse beside it"},
      {
        backend: #clickhouse,
        reason: "drops envio_info's instance with Postgres SQL, which a run keeping no entity in Postgres skips",
      },
    ],
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source as _) =>
      await expectOlderVersionRefusal(
        ~t,
        ~indexer,
        pgSchema => `ALTER TABLE "${pgSchema}"."envio_info" DROP COLUMN "instance";`,
      ),
  )
})

let hasura = await MockHasura.start()
let scenarioInHasura = {
  ...scenario,
  config: scenario.config->Config.Testing.withHasura({
    enabled: true,
    graphqlEndpoint: hasura.endpoint,
    role: "admin",
    secret: "testing",
    responseLimit: 50,
    aggregateEntities: [],
  }),
}

// What says at which block a chain stopped came later, and needs no resync.
describe("Restarting onto a schema an envio before indexing errors wrote", () => {
  Async.afterAll(() => hasura.close())

  scenarioInHasura->Scenario.it(
    "goes on, adds what is missing, and has Hasura read it again",
    ~unsupported=[
      {
        backend: #clickhouse,
        reason: "drops the column with Postgres SQL, which a run keeping no entity in Postgres skips",
      },
    ],
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source as _) => {
      let pgSchema = indexer.pgSchema
      await indexer.usePostgresSql(
        async sql => {
          for idx in 0 to 2 {
            let _ = await sql->Sql.queryForTests(
              [
                `DROP TABLE "${pgSchema}"."envio_running_batches";`,
                `ALTER TABLE "${pgSchema}"."envio_chains" DROP COLUMN "indexing_error_block" CASCADE;`,
                `CREATE VIEW "${pgSchema}"."_meta" AS SELECT "id" AS "chainId", "ecosystem" AS "ecosystem", "start_block" AS "startBlock", "end_block" AS "endBlock", "progress_block" AS "progressBlock", "progress_block_time" AS "progressBlockTime", "buffer_block" AS "bufferBlock", "first_event_block" AS "firstEventBlock", "events_processed"::float4 AS "eventsProcessed", "source_block" AS "sourceBlock", "ready_at" AS "readyAt", ("ready_at" IS NOT NULL) AS "isReady" FROM "${pgSchema}"."envio_chains" ORDER BY "id";`,
              ]->Array.getUnsafe(idx),
            )
          }
        },
      )

      let requestCount = hasura.requests->Array.length

      let restarted = await indexer.restart()

      t.expect(
        hasura.requests->Array.slice(~start=requestCount)->Array.map(request => request.body),
      ).toEqual([%raw(`{"type": "reload_metadata", "args": {"reload_sources": ["default"]}}`)])
      await restarted.usePostgresSql(
        async sql => {
          let meta: array<JSON.t> = await sql->Sql.queryForTests(
            `SELECT "chainId", "hasIndexingError", "indexingErrorBlock" FROM "${pgSchema}"."_meta";`,
          )
          t.expect(meta).toEqual(
            %raw(`[{"chainId": 1, "hasIndexingError": false, "indexingErrorBlock": null}]`),
          )
        },
      )
    },
  )
})
