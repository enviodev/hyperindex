open Vitest

let schema = `
type Counter {
  id: ID!
  count: BigInt!
}
type GlobalCounter @crossChain {
  id: ID!
  count: BigInt!
}
`

let configYaml = (~disableDefaultCrossChain) =>
  `
name: cross-chain
${disableDefaultCrossChain ? "disable_default_cross_chain: true" : ""}
contracts:
  - name: Counters
    events:
      - event: Bumped(uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: Counters
        address: "0x1111111111111111111111111111111111111111"
`

let perChainConfig = InternalTestIndexer.fromUserApi(
  ~configYaml=configYaml(~disableDefaultCrossChain=true),
  ~schema,
).config

let entityConfig = (config: Config.t, name) =>
  config.userEntities->Array.find(e => e.name === name)->Option.getOrThrow

let counter = perChainConfig->entityConfig("Counter")
let globalCounter = perChainConfig->entityConfig("GlobalCounter")

describe("disable_default_cross_chain", () => {
  it("Resolves the default and each entity's own scope", t => {
    t.expect((
      perChainConfig.defaultCrossChain,
      counter.crossChain,
      globalCounter.crossChain,
    )).toEqual((false, false, true))
  })

  it("Leaves entities cross-chain without the flag", t => {
    let config = InternalTestIndexer.fromUserApi(
      ~configYaml=configYaml(~disableDefaultCrossChain=false),
      ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
    ).config
    t.expect((config.defaultCrossChain, (config->entityConfig("Counter")).crossChain)).toEqual((
      true,
      true,
    ))
  })

  it("Appends a chain-id column only to per-chain entity tables", t => {
    t.expect((
      counter.table->Table.getChainIdField->Option.map(f => f.fieldName),
      globalCounter.table->Table.getChainIdField,
    )).toEqual((Some("chainId"), None))
  })
})

// The sequence decides the checkpoints table's key: ids are only unique within
// a chain where each chain counts its own, and under one shared sequence every
// bound a rollback or a prune applies is an id range.
describe("Checkpoint sequence", () => {
  let sequenceOf = (~schema) =>
    InternalTestIndexer.fromUserApi(
      ~configYaml=configYaml(~disableDefaultCrossChain=true),
      ~schema,
    ).config.checkpointSequence

  it("Counts each chain on its own when every entity is per-chain", t => {
    t.expect(
      sequenceOf(
        ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
      ),
    ).toBe(PerChain)
  })

  it("Shares one count once a cross-chain entity is in the schema", t => {
    t.expect(
      sequenceOf(
        ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
type Total @crossChain {
  id: ID!
  count: BigInt!
}
`,
      ),
    ).toBe(SharedAcrossChains)
  })
})

// The appended column is spelled by the backend's `column_name_format`, while
// the entity object and the getWhere filter keep using `chainId`. The two names
// are used in different places, so pin both.
describe("Per-chain entities under snake_case columns", () => {
  let snakeConfig = InternalTestIndexer.fromUserApi(
    ~configYaml=configYaml(~disableDefaultCrossChain=true) ++ `storage:
  postgres:
    column_name_format: snake_case
`,
    ~schema,
  ).config
  let snakeCounter = snakeConfig->entityConfig("Counter")

  it("Keeps the API field name but writes the snake_case column", t => {
    let field = snakeCounter.table->Table.getChainIdField->Option.getOrThrow
    t.expect((field.fieldName, field->Table.getPgDbFieldName)).toEqual(("chainId", "chain_id"))
  })

  it("Keys the getWhere filter by the API name", t => {
    t.expect(
      snakeCounter.table
      ->Table.queryFields
      ->Dict.get("chainId")
      ->Option.map(f => f.pgDbFieldName),
    ).toEqual(Some("chain_id"))
  })
})

describe("Chain-id stamping", () => {
  let entity =
    {"id": "total", "count": 5n}->(Utils.magic: {"id": string, "count": bigint} => Internal.entity)

  it("Copies the entity rather than mutating the handler's object", t => {
    let stamped = entity->Internal.stampChainId(~fieldName="chainId", ~chainId=137->ChainId.fromInt)
    t.expect((
      stamped->(Utils.magic: Internal.entity => {"id": string, "count": bigint, "chainId": int}),
      entity->(Utils.magic: Internal.entity => {..})->Obj.magic->Dict.keysToArray,
    )).toEqual(({"id": "total", "count": 5n, "chainId": 137}, ["id", "count"]))
  })
})

describe("Effect scope defaults", () => {
  let makeEffect = (~crossChain=?) =>
    Envio.createEffect(
      {
        name: "probe",
        input: S.string,
        output: S.string,
        rateLimit: Disable,
        ?crossChain,
      },
      async ({input}) => input,
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

  it("Leaves an unset scope for the config to resolve", t => {
    t.expect((
      makeEffect().crossChain,
      makeEffect(~crossChain=true).crossChain,
      makeEffect(~crossChain=false).crossChain,
    )).toEqual((None, Some(true), Some(false)))
  })

  it("Resolves an unset scope against the config default", t => {
    let resolve = (effect: Internal.effect, ~defaultCrossChain) =>
      effect.crossChain->Option.getOr(defaultCrossChain)
    t.expect((
      makeEffect()->resolve(~defaultCrossChain=false),
      makeEffect()->resolve(~defaultCrossChain=true),
      makeEffect(~crossChain=true)->resolve(~defaultCrossChain=false),
    )).toEqual((false, true, true))
  })
})

// `envio_info` is diffed path by path against the JSON stored on the last
// successful init, so a field that only ever repeats a default would force
// every project predating it to reset and reindex.
describe("Public config compatibility", () => {
  let publicJson = (~schema, ~disableDefaultCrossChain) =>
    Core.fromUserApi(~schema, configYaml(~disableDefaultCrossChain)).config->JSON.parseOrThrow

  let key = (json: JSON.t, k) =>
    switch json {
    | Object(d) => d->Dict.get(k)
    | _ => None
    }

  let entityKey = (json, name, k) =>
    json
    ->key("entities")
    ->Option.flatMap(entities =>
      switch entities {
      | Array(arr) => arr->Array.find(e => e->key("name") === Some(JSON.Encode.string(name)))
      | _ => None
      }
    )
    ->Option.flatMap(e => e->key(k))

  it("Omits the scope fields a default project would only repeat", t => {
    let json = publicJson(
      ~schema=`
type Counter {
  id: ID!
  count: BigInt!
}
`,
      ~disableDefaultCrossChain=false,
    )
    t.expect((json->key("defaultCrossChain"), json->entityKey("Counter", "crossChain"))).toEqual((
      None,
      None,
    ))
  })

  it("Emits only the scopes that differ from the resolved default", t => {
    let json = publicJson(~schema, ~disableDefaultCrossChain=true)
    t.expect((
      json->key("defaultCrossChain"),
      json->entityKey("Counter", "crossChain"),
      json->entityKey("GlobalCounter", "crossChain"),
    )).toEqual((Some(JSON.Encode.bool(false)), None, Some(JSON.Encode.bool(true))))
  })
})
