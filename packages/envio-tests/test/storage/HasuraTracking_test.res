open Vitest

// A schema the indexer creates from scratch is tracked in Hasura: the
// indexer's public tables and every entity Postgres keeps, read permissions,
// and the relationships between the entities.

let configYaml = `
name: hasura-tracking
disable_default_cross_chain: true
storage:
  postgres:
    default: true
    column_name_format: snake_case
  clickhouse: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Transfer(address indexed from, address indexed to, uint256 value)
`

let schema = `
"""Who holds what"""
type Holder {
  id: ID!
  """Transfers seen"""
  transferCount: Int!
  account: Account!
  registry: Registry!
  token: Token!
}

type Account {
  id: ID!
  """Its holders"""
  holders: [Holder!]! @derivedFrom(field: "account")
}

type Registry @crossChain {
  id: ID!
}

type Secret @internal {
  id: ID!
}

type Token @storage(clickhouse: true) {
  id: ID!
}
`

let scenarioTrackedBy = (~enabled=true, hasura: MockHasura.t) => {
  let scenario = Scenario.make(~supervised=false, ~configYaml, ~schema)
  {
    ...scenario,
    config: scenario.config->Config.Testing.withEnv(
      dict{
        "ENVIO_HASURA": Null.make(enabled ? "true" : "false"),
        "HASURA_GRAPHQL_ENDPOINT": Null.make(hasura.endpoint),
        "HASURA_GRAPHQL_ROLE": Null.make("admin"),
        "HASURA_GRAPHQL_ADMIN_SECRET": Null.make("testing"),
        "ENVIO_HASURA_RESPONSE_LIMIT": Null.make("50"),
        "ENVIO_HASURA_PUBLIC_AGGREGATE": Null.make(`["Account"]`),
      },
    ),
  }
}

let request = (body): MockHasura.request => {
  path: "/v1/metadata",
  role: Some("admin"),
  secret: Some("testing"),
  contentType: Some("application/json"),
  body: body->JSON.parseOrThrow,
}

let permission = (~pgSchema, ~table, ~aggregated) =>
  request(
    `{"type": "pg_create_select_permission", "args": {"table": {"schema": "${pgSchema}", "name": "${table}"}, "role": "public", "source": "default", "permission": {"columns": "*", "filter": {}, "limit": 50, "allow_aggregations": ${aggregated
        ? "true"
        : "false"}}}}`,
  )

let trackTables = (~pgSchema) =>
  request(
    `{"type": "pg_track_tables", "args": {"allow_warnings": false, "tables": [
      {"table": {"name": "raw_events", "schema": "${pgSchema}"}, "configuration": {"custom_name": "raw_events"}},
      {"table": {"name": "_meta", "schema": "${pgSchema}"}, "configuration": {"custom_name": "_meta"}},
      {"table": {"name": "chain_metadata", "schema": "${pgSchema}"}, "configuration": {"custom_name": "chain_metadata"}},
      {"table": {"name": "Account", "schema": "${pgSchema}"}, "configuration": {"custom_name": "Account", "column_config": {"chain_id": {"custom_name": "chainId"}}}},
      {"table": {"name": "Holder", "schema": "${pgSchema}"}, "configuration": {"custom_name": "Holder", "comment": "Who holds what", "column_config": {"transfer_count": {"custom_name": "transferCount", "comment": "Transfers seen"}, "chain_id": {"custom_name": "chainId"}}}},
      {"table": {"name": "Registry", "schema": "${pgSchema}"}, "configuration": {"custom_name": "Registry"}}
    ]}}`,
  )

// Holder's reference to Token has no relationship: Token is kept in
// ClickHouse alone. Secret is @internal, so no table of its own either.
let tracking = (~pgSchema) => [
  // Sent before the schema is created, so it also checks Hasura is live.
  request(`{"type": "clear_metadata", "args": {}}`),
  request(`{"type": "reload_metadata", "args": {"reload_sources": ["default"]}}`),
  trackTables(~pgSchema),
  permission(~pgSchema, ~table="raw_events", ~aggregated=false),
  permission(~pgSchema, ~table="_meta", ~aggregated=false),
  permission(~pgSchema, ~table="chain_metadata", ~aggregated=false),
  permission(~pgSchema, ~table="Account", ~aggregated=true),
  permission(~pgSchema, ~table="Holder", ~aggregated=false),
  permission(~pgSchema, ~table="Registry", ~aggregated=false),
  // Both sides are per-chain, so the chain joins alongside the id.
  request(
    `{"type": "pg_create_array_relationship", "args": {"table": {"schema": "${pgSchema}", "name": "Account"}, "name": "holders", "source": "default", "using": {"manual_configuration": {"remote_table": {"schema": "${pgSchema}", "name": "Holder"}, "column_mapping": {"id": "account_id", "chain_id": "chain_id"}}}, "comment": "Its holders"}}`,
  ),
  request(
    `{"type": "pg_create_object_relationship", "args": {"table": {"schema": "${pgSchema}", "name": "Holder"}, "name": "account", "source": "default", "using": {"manual_configuration": {"remote_table": {"schema": "${pgSchema}", "name": "Account"}, "column_mapping": {"account_id": "id", "chain_id": "chain_id"}}}}}`,
  ),
  // Registry is cross-chain: the id alone resolves it.
  request(
    `{"type": "pg_create_object_relationship", "args": {"table": {"schema": "${pgSchema}", "name": "Holder"}, "name": "registry", "source": "default", "using": {"manual_configuration": {"remote_table": {"schema": "${pgSchema}", "name": "Registry"}, "column_mapping": {"registry_id": "id"}}}}}`,
  ),
]

// Every line the tracking logged, trace included, with its level.
let hasuraLogs = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String(level)), Some(String(msg)))
      if msg->String.toLowerCase->String.includes("hasura") =>
      Some((
        level,
        msg,
        line
        ->Dict.toArray
        ->Array.filter(((key, _)) => key !== "msg" && key !== "level")
        ->Dict.fromArray,
      ))
    | _ => None
    }
  )
let tableNames: JSON.t = %raw(`["raw_events", "_meta", "chain_metadata", "Account", "Holder", "Registry"]`)

let answeredHasura = await MockHasura.start()
let jsonType = body =>
  switch body->JSON.Decode.object->Option.flatMap(body => body->Dict.get("type")) {
  | Some(String(type_)) => type_
  | _ => ""
  }
let refusingHasura = await MockHasura.start(~reply=body =>
  switch body->jsonType {
  // What Hasura answers when the metadata already has it.
  | "pg_track_tables" => {
      status: 400,
      body: %raw(`{"code": "already-tracked", "error": "view/table already tracked"}`),
    }
  | "pg_create_object_relationship"
    if body->JSON.stringify->String.includes(`"name":"registry"`) => {
      status: 400,
      body: %raw(`{"code": "invalid-configuration", "error": "inconsistent"}`),
    }
  | _ => MockHasura.succeeded
  }
)
let resettingHasura = await MockHasura.start(~reply=body =>
  switch body->jsonType {
  | "reload_metadata" | "pg_track_tables" => {
      status: 503,
      body: %raw(`{"error": "unavailable"}`),
    }
  | _ => MockHasura.succeeded
  }
)
let unusedHasura = await MockHasura.start()
let keptHasura = await MockHasura.start()
let downHasura = await MockHasura.start(~reply=_ => {
  status: 503,
  body: %raw(`{"error": "unavailable"}`),
})
// What Hasura answers a wrong `HASURA_GRAPHQL_ADMIN_SECRET`.
let denyingHasura = await MockHasura.start(~reply=_ => {
  status: 400,
  body: %raw(`{"code": "access-denied", "error": "invalid x-hasura-admin-secret/x-hasura-access-key", "path": "$"}`),
})
afterAll(() =>
  [
    answeredHasura,
    refusingHasura,
    resettingHasura,
    unusedHasura,
    keptHasura,
    downHasura,
    denyingHasura,
  ]
  ->Array.map(h => h.close())
  ->ignore
)

describe("Hasura tracking", () => {
  scenarioTrackedBy(
    answeredHasura,
  )->Scenario.it(
    "tracks a new schema once, and not again on a resume",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      source(1).setAutoHeight(10)
      let resumed = await indexer.restart()
      t.expect((answeredHasura.requests, resumed->hasuraLogs)).toEqual((
        tracking(~pgSchema=indexer.pgSchema),
        [
          ("info", "Tracking tables in Hasura", dict{}),
          ("trace", "Hasura metadata cleared", dict{}),
          ("trace", "Hasura metadata reloaded", dict{}),
          ("trace", "Hasura finished tracking tables", dict{"tableNames": tableNames}),
          ("info", "Hasura configuration completed", dict{}),
        ],
      ))
    },
  )

  scenarioTrackedBy(
    refusingHasura,
  )->Scenario.it(
    "retries what Hasura refuses, logs it and sends the rest",
    ~sources=[{chain: 1}],
    ~timeout=20_000,
    async (~t, ~indexer, ~source as _) => {
      let tracking = tracking(~pgSchema=indexer.pgSchema)
      let registry = tracking->Array.getUnsafe(tracking->Array.length - 1)
      t.expect((refusingHasura.requests, indexer->hasuraLogs)).toEqual((
        // One try and three retries.
        tracking->Array.concat([registry, registry, registry]),
        [
          ("info", "Tracking tables in Hasura", dict{}),
          ("trace", "Hasura metadata cleared", dict{}),
          ("trace", "Hasura metadata reloaded", dict{}),
          ("trace", "Hasura tables already tracked", dict{"tableNames": tableNames}),
          (
            "warn",
            "Hasura configuration request failed. Indexing will still work - but you may have issues querying data via GraphQL.",
            dict{
              "err": JSON.String(`Hasura responded with 400 Bad Request: {"code":"invalid-configuration","error":"inconsistent"}`),
            },
          ),
          ("info", "Hasura configuration completed", dict{}),
        ],
      ))
    },
  )

  scenarioTrackedBy(
    resettingHasura,
  )->Scenario.it(
    "logs a failed reload and track once each, and sends the rest",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source as _) => {
      let err = JSON.String(`Hasura responded with 503 Service Unavailable: {"error":"unavailable"}`)
      t.expect((resettingHasura.requests, indexer->hasuraLogs)).toEqual((
        tracking(~pgSchema=indexer.pgSchema),
        [
          ("info", "Tracking tables in Hasura", dict{}),
          ("trace", "Hasura metadata cleared", dict{}),
          (
            "error",
            "There was an issue reloading hasura metadata - table tracking may race with schema creation.",
            dict{"err": err},
          ),
          (
            "error",
            "There was an issue tracking tables in hasura - indexing may still work - but you may have issues querying the data in hasura.",
            dict{
              "tableNames": tableNames,
              "err": err,
            },
          ),
          ("info", "Hasura configuration completed", dict{}),
        ],
      ))
    },
  )

  scenarioTrackedBy(
    ~enabled=false,
    unusedHasura,
  )->Scenario.it("leaves Hasura alone when it's turned off", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source as _,
  ) => {
    t.expect((unusedHasura.requests, indexer->hasuraLogs)).toEqual(([], []))
  })

  // A fresh start against it, from a run that had Hasura off.
  scenarioTrackedBy(
    ~enabled=false,
    unusedHasura,
  )->Scenario.it(
    "doesn't start when Hasura isn't live, and leaves the database as it was",
    ~sources=[{chain: 1}],
    ~timeout=20_000,
    async (~t, ~indexer, ~source) => {
      let config =
        scenarioTrackedBy(downHasura).config->Scenario.withMockSources(~sources=[(1, source(1))])
      // The tables, and the row naming the instance each initialize writes.
      let database = async () => {
        let database = ref(([], []))
        await indexer.usePostgresSql(
          async sql => {
            let pgSchema = indexer.pgSchema
            let info: array<{
              "row": string,
            }> = await sql->Sql.queryForTests(
              `SELECT row_to_json(info)::text AS "row" FROM "${pgSchema}".envio_info info;`,
            )
            database :=
              (await sql->PgCatalog.tables(~pgSchema), info->Array.map(info => info["row"]))
          },
        )
        database.contents
      }
      let databaseBefore = await database()
      let refusal = switch await indexer.restart(~config, ~reset=true, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      | exception Persistence.StorageError({message}) => Some(message)
      }
      t.expect((
        refusal,
        downHasura.requests->Array.map(request => request.body),
        await database(),
      )).toEqual((
        Some(
          `The indexer's request to clear Hasura's metadata at ${downHasura.endpoint} failed, so the GraphQL API can't be set up: Hasura responded with 503 Service Unavailable: {"error":"unavailable"}. Check that Hasura is running and that HASURA_GRAPHQL_ADMIN_SECRET is its admin secret, or set ENVIO_HASURA=false to run without it, then start the indexer again.`,
        ),
        // One try and three retries.
        Array.make(~length=4, %raw(`{"type": "clear_metadata", "args": {}}`)),
        databaseBefore,
      ))
    },
  )

  // Clearing Hasura's metadata waits for the stores' checks, so a start they
  // refuse leaves Hasura serving what it served.
  scenarioTrackedBy(
    ~enabled=false,
    unusedHasura,
  )->Scenario.it(
    "leaves Hasura alone when Postgres refuses the start",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let config =
        scenarioTrackedBy(keptHasura).config->Scenario.withMockSources(~sources=[(1, source(1))])
      // Without its chains table the schema reads as someone else's, and an
      // empty ClickHouse leaves the refusal to Postgres.
      await indexer.usePostgresSql(
        async sql => {
          let _: array<unknown> = await sql->Sql.queryForTests(
            `ALTER TABLE "${indexer.pgSchema}".envio_chains RENAME TO user_chains;`,
          )
        },
      )
      await TestClickHouse.drop(~database=TestClickHouse.currentDatabase())
      let refusal = switch await indexer.restart(~config, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      | exception Persistence.StorageError({message}) => Some(message)
      }
      t.expect((refusal, keptHasura.requests)).toEqual((
        Some(
          `Cannot run Envio migrations on PostgreSQL schema "${indexer.pgSchema}" because it contains non-Envio tables. Running migrations would delete all data in this schema.

To resolve this:
1. If you want to use this schema, first backup any important data, then drop it with: "pnpm envio local db-migrate down"
2. Or specify a different schema name by setting the "ENVIO_PG_SCHEMA" environment variable
3. Or manually drop the schema in your database if you're certain the data is not needed.`,
        ),
        [],
      ))
    },
  )

  scenarioTrackedBy(
    ~enabled=false,
    unusedHasura,
  )->Scenario.it(
    "doesn't start when Hasura refuses the admin secret",
    ~sources=[{chain: 1}],
    ~timeout=20_000,
    async (~t, ~indexer, ~source) => {
      let config =
        scenarioTrackedBy(denyingHasura).config->Scenario.withMockSources(~sources=[(1, source(1))])
      let refusal = switch await indexer.restart(~config, ~reset=true, ()) {
      | _ => None
      | exception JsExn(e) => e->JsExn.message
      | exception Persistence.StorageError({message}) => Some(message)
      }
      t.expect((refusal, denyingHasura.requests->Array.length)).toEqual((
        Some(
          `The indexer's request to clear Hasura's metadata at ${denyingHasura.endpoint} failed, so the GraphQL API can't be set up: Hasura responded with 400 Bad Request: {"code":"access-denied","error":"invalid x-hasura-admin-secret/x-hasura-access-key","path":"$"}. Check that Hasura is running and that HASURA_GRAPHQL_ADMIN_SECRET is its admin secret, or set ENVIO_HASURA=false to run without it, then start the indexer again.`,
        ),
        // One try and three retries.
        4,
      ))
    },
  )
})
