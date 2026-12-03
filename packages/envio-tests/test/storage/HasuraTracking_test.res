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
  let env = scenario.config.env
  {
    ...scenario,
    config: {
      ...scenario.config,
      env: {
        ...env,
        hasura: {
          ...env.hasura,
          enabled,
          graphqlEndpoint: hasura.endpoint,
          role: "admin",
          secret: "testing",
          responseLimit: 50,
          aggregateEntities: ["Account"],
        },
      },
    },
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

let warnings = (indexer: IndexerRunner.t) =>
  indexer.infoAndAboveLogs()->Array.filter(entry => entry.msg->String.includes("Hasura"))

let answeredHasura = await MockHasura.start()
let refusingHasura = await MockHasura.start(~reply=body =>
  switch body->JSON.Decode.object->Option.flatMap(body => body->Dict.get("type")) {
  // What Hasura answers when the metadata already has it.
  | Some(String("pg_track_tables")) => {
      status: 400,
      body: %raw(`{"code": "already-tracked", "error": "view/table already tracked"}`),
    }
  | Some(String("pg_create_object_relationship")) => {
      status: 400,
      body: %raw(`{"code": "invalid-configuration", "error": "inconsistent"}`),
    }
  | _ => MockHasura.succeeded
  }
)
let downHasura = await MockHasura.start(~reply=_ => {
  status: 503,
  body: %raw(`{"error": "unavailable"}`),
})
let unusedHasura = await MockHasura.start()
afterAll(() =>
  [answeredHasura, refusingHasura, downHasura, unusedHasura]->Array.map(h => h.close())->ignore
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
      t.expect((answeredHasura.requests, resumed->warnings)).toEqual((
        tracking(~pgSchema=indexer.pgSchema),
        [
          {msg: "Tracking tables in Hasura", params: dict{}},
          {msg: "Hasura configuration completed", params: dict{}},
        ],
      ))
    },
  )

  scenarioTrackedBy(refusingHasura)->Scenario.it(
    "logs what Hasura refuses and sends the rest",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source as _) => {
      let pgSchema = indexer.pgSchema
      let refused = (~relationship) =>
        tracking(~pgSchema)
        ->Array.find(
          request =>
            request.body
            ->JSON.stringify
            ->String.includes(`"name":"${relationship}","source"`),
        )
        ->Option.getOrThrow
      let warning = (~relationship): IndexerRunner.logEntry => {
        msg: "Hasura refused a request to set up the GraphQL API. Indexing continues, but GraphQL may not serve what the request was for.",
        params: dict{
          "request": refused(~relationship).body,
          "status": JSON.Number(400.),
          "response": JSON.String(`{"code":"invalid-configuration","error":"inconsistent"}`),
        },
      }
      t.expect((refusingHasura.requests, indexer->warnings)).toEqual((
        tracking(~pgSchema),
        [
          {msg: "Tracking tables in Hasura", params: dict{}},
          warning(~relationship="account"),
          warning(~relationship="registry"),
          {msg: "Hasura configuration completed", params: dict{}},
        ],
      ))
    },
  )

  scenarioTrackedBy(
    downHasura,
  )->Scenario.it(
    "stops once Hasura can't be reached, and indexing goes on",
    ~sources=[{chain: 1}],
    ~timeout=20_000,
    async (~t, ~indexer, ~source as _) => {
      t.expect((
        downHasura.requests->Array.map(request => request.body),
        indexer->warnings,
      )).toEqual((
        // One try and three retries.
        Array.make(~length=4, %raw(`{"type": "clear_metadata", "args": {}}`)),
        [
          {msg: "Tracking tables in Hasura", params: dict{}},
          {
            msg: "Couldn't reach Hasura, so the GraphQL API isn't set up. Indexing continues. Check HASURA_GRAPHQL_ENDPOINT and that Hasura is running, then start the indexer from scratch to track the tables.",
            params: dict{
              "endpoint": JSON.String(downHasura.endpoint),
              "err": JSON.String(`503 Service Unavailable: {"error":"unavailable"}`),
            },
          },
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
    t.expect((unusedHasura.requests, indexer->warnings)).toEqual(([], []))
  })
})
