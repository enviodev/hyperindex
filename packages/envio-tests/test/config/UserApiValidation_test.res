open Vitest

let expectParseError = (t, ~schema=?, ~env=?, ~files=?, yaml, message) => {
  let actual = try {
    InternalTestIndexer.fromUserApi(~schema?, ~env?, ~files?, ~configYaml=yaml)->ignore
    "the parse to fail, but it succeeded"
  } catch {
  | JsExn(e) => e->JsExn.message->Option.getOr("an error with a message")
  }
  t.expect(actual).toBe(message)
}

let parseAddressConfig = (~addressFormat="checksum", ~contractName="ERC20", address): Config.t =>
  InternalTestIndexer.fromUserApi(
    ~configYaml=`
name: address-config
address_format: ${addressFormat}
contracts:
  - name: ${contractName}
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ${contractName}
        address: "${address}"
`,
  ).config

let firstContract = (config: Config.t): Config.contract => {
  let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
  chain.contracts->Array.getUnsafe(0)
}

describe("InternalTestIndexer.fromUserApi validation", () => {
  it("parses user YAML with explicit env and no project schema", t => {
    let env = dict{"RPC_URL": "https://rpc.example.test", "START_BLOCK": "42"}

    let {config} = InternalTestIndexer.fromUserApi(
      ~env,
      ~configYaml=`
name: in-memory
chains:
  - id: 1
    rpc:
      url: \${RPC_URL}
      for: sync
    start_block: \${START_BLOCK}
`,
    )

    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(config.name).toBe("in-memory")
    t.expect(config.userEntities->Array.length).toBe(0)
    t.expect(chain.startBlock).toEqual(Config.Block(42))

    switch chain.sourceConfig {
    | Config.EvmSourceConfig({rpcs}) => {
        let rpc = rpcs->Array.getUnsafe(0)
        t.expect(rpc.url).toBe("https://rpc.example.test")
      }
    | _ => t.expect("unexpected source").toBe("EVM RPC source")
    }
  })

  it("omits RPC entries whose url interpolates to nothing, quoted or not", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~env=dict{},
      ~configYaml=`
name: optional-rpc
chains:
  - id: 1
    rpc:
      - url: \${ENVIO_RPC_URL_1:-}
        for: realtime
        ws: \${ENVIO_WS_URL_1:-}
      - url: "\${ENVIO_RPC_URL_2:-}"
        for: fallback
    start_block: 0
`,
    )

    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(chain.sourceConfig).toEqual(
      Config.EvmSourceConfig({
        hypersync: Some(Config.hyperSync("https://1.hypersync.xyz", ~env=config.env)),
        rpcs: [],
      }),
    )
  })

  it("keeps an RPC entry whose quoted ws interpolates to nothing, without the ws", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~env=dict{"ENVIO_RPC_URL_1": "https://rpc.example.test"},
      ~configYaml=`
name: optional-ws
chains:
  - id: 1
    rpc:
      - url: \${ENVIO_RPC_URL_1:-}
        for: realtime
        ws: "\${ENVIO_WS_URL_1:-}"
    start_block: 0
`,
    )

    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(chain.sourceConfig).toEqual(
      Config.EvmSourceConfig({
        hypersync: Some(Config.hyperSync("https://1.hypersync.xyz", ~env=config.env)),
        rpcs: [
          {
            url: "https://rpc.example.test",
            sourceFor: Source.Realtime,
            syncConfig: {},
            ws: None,
            headers: None,
          },
        ],
      }),
    )
  })

  it("resolves ABI paths from caller-provided virtual files", t => {
    let files = dict{
      "abis/token.json": `[{"type":"event","name":"Transfer","inputs":[],"anonymous":false}]`,
    }

    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~configYaml=`
name: virtual-abi
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        abi_file_path: abis/token.json
        address: "0x0000000000000000000000000000000000000001"
        events:
          - event: Transfer
`,
    )

    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let contract = chain.contracts->Array.getUnsafe(0)
    let event = contract.events->Array.getUnsafe(0)
    t.expect(contract.events->Array.length).toBe(1)
    t.expect(event.name).toBe("Transfer")
  })
})

describe("EVM config YAML", () => {
  [("greeter", "Greeter"), ("Greeter", "Greeter")]->Array.forEach(((inputName, expectedName)) => {
    it(
      `normalizes contract name ${inputName}`,
      t => {
        let contract =
          parseAddressConfig(
            ~contractName=inputName,
            "0x0000000000000000000000000000000000000001",
          )->firstContract
        t.expect(contract.name).toBe(expectedName)
      },
    )
  })

  it("preserves a full 20-byte address through the complete YAML pipeline", t => {
    let address = "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"
    let contract = parseAddressConfig(address)->firstContract
    let parsed = contract.addresses->Array.getUnsafe(0)
    t.expect(parsed->Address.toString).toBe(address)
  })

  [
    ("checksum", "0xa2f6e6029638ccb484a2ccb6414499ad3e825cac"),
    ("checksum", "0xA2F6E6029638CCB484A2CCB6414499AD3E825CAC"),
    ("lowercase", "0xa2f6e6029638ccb484a2ccb6414499ad3e825cac"),
    ("lowercase", "0xA2F6E6029638CCB484A2CCB6414499AD3E825CAC"),
    ("lowercase", "0xa2F6E6029638cCb484A2ccb6414499aD3e825CaC"),
    ("checksum", "0xA2f6e6029638ccb484a2ccb6414499ad3e825CAC"),
    ("lowercase", "0xA2f6e6029638ccb484a2ccb6414499ad3e825CAC"),
  ]->Array.forEach(((addressFormat, address)) => {
    it(
      `normalizes ${address} with address_format: ${addressFormat}`,
      t => {
        let contract = parseAddressConfig(~addressFormat, address)->firstContract
        let parsed = contract.addresses->Array.getUnsafe(0)
        t.expect(parsed->Address.toString).toBe(
          switch addressFormat {
          | "lowercase" => "0xa2f6e6029638ccb484a2ccb6414499ad3e825cac"
          | _ => "0xa2F6E6029638cCb484A2ccb6414499aD3e825CaC"
          },
        )
      },
    )
  })

  ["checksum", "lowercase"]->Array.forEach(addressFormat => {
    [
      "0xfoo",
      "0Xa2f6e6029638ccb484a2ccb6414499ad3e825cac",
      "a2f6e6029638ccb484a2ccb6414499ad3e825cac",
    ]->Array.forEach(
      address => {
        it(
          `rejects ${address} with address_format: ${addressFormat}`,
          t => {
            t->toThrowErrorEqual(
              () => parseAddressConfig(~addressFormat, address)->ignore,
              `Contract "ERC20" on chain 1 has invalid address "${address}". Expected a 20-byte hex string starting with 0x.`,
            )
          },
        )
      },
    )
  })

  // https://github.com/enviodev/hyperindex/issues/1187
  it("accepts one address assigned to two contracts on the same chain", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: shared-address
contracts:
  - name: AaveToken
    events:
      - event: Transfer()
  - name: AaveV3
    events:
      - event: DelegateChanged()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: AaveToken
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
      - name: AaveV3
        address: "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9"
`,
    )
    t.expect(
      (config.chainMap->ChainMap.values->Array.getUnsafe(0)).contracts->Array.map(
        contract => (contract.name, contract.addresses),
      ),
    ).toEqual([
      ("AaveToken", ["0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"->Address.unsafeFromString]),
      ("AaveV3", ["0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"->Address.unsafeFromString]),
    ])
  })

  it("rejects a contract named like an Object prototype key", t => {
    expectParseError(
      t,
      `
name: proto-contract
contracts:
  - name: __proto__
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: __proto__
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
`,
      "The config contains reserved words for contract names: \"__proto__\". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.",
    )
  })

  // Codegen capitalizes every config name before it reaches an identifier
  // position, so a keyword of the generated languages is only ever a keyword in
  // the YAML.
  it("accepts contract and event names that are keywords of the generated languages", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: keyword-config
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: let
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
        events:
          - event: module()
          - event: switch()
`,
    )
    t.expect(
      (config.chainMap->ChainMap.values->Array.getUnsafe(0)).contracts->Array.map(
        contract => (contract.name, contract.events->Array.map(event => event.name)),
      ),
    ).toEqual([("Let", ["module", "switch"])])
  })

  it("rejects an address listed twice for one contract", t => {
    expectParseError(
      t,
      `
name: duplicate-address
contracts:
  - name: AaveToken
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: AaveToken
        address:
          - "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
          - "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9"
`,
      "Address 0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9 is listed multiple times for the contract AaveToken on chain 1. Please remove the duplicate from your config.",
    )
  })

  it("allows the same address on different chains", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: multichain-address
contracts:
  - name: AaveToken
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: AaveToken
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
  - id: 137
    start_block: 0
    contracts:
      - name: AaveToken
        address: "0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"
`,
    )
    t.expect(config.chainMap->ChainMap.values->Array.length).toBe(2)
  })

  it("parses entity and field descriptions from schema text", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`
"""A user of the protocol"""
type User {
  """The user's address"""
  id: ID!
  balance: BigInt!
  """Tokens owned by this user"""
  tokens: [Token!]! @derivedFrom(field: "owner")
}

type Token {
  id: ID!
  owner: User!
}
`,
      ~configYaml=`
name: descriptions
chains:
  - id: 1
    start_block: 0
`,
    )
    let user = config.userEntitiesByName->Dict.getUnsafe("User")
    t.expect({
      "entity": user.table.description,
      "id": switch user.table.fields->Array.getUnsafe(0) {
      | Table.Field(field) => field.description
      | _ => None
      },
      "derived": switch user.table.fields->Array.getUnsafe(2) {
      | Table.DerivedFrom(field) => field.description
      | _ => None
      },
    }).toEqual({
      "entity": Some("A user of the protocol"),
      "id": Some("The user's address"),
      "derived": Some("Tokens owned by this user"),
    })
  })

  it("resolves entity storage directives and config defaults together", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`
type User { id: ID! }
type Snapshot @storage(clickhouse: true) { id: ID! }
`,
      ~configYaml=`
name: storage-routing
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
    )
    let user = config.userEntitiesByName->Dict.getUnsafe("User")
    let snapshot = config.userEntitiesByName->Dict.getUnsafe("Snapshot")
    t.expect((user.storage, snapshot.storage)).toEqual((
      {Internal.postgres: true, clickhouse: true},
      {Internal.postgres: false, clickhouse: true},
    ))
  })

  it("keeps every entity in ClickHouse alone when it is the default", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`type User { id: ID! }`,
      ~configYaml=`
name: clickhouse-entities
storage:
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
    )
    t.expect((
      (config.storage.postgres, config.storage.clickhouse),
      (config.userEntitiesByName->Dict.getUnsafe("User")).storage,
    )).toEqual(((true, true), {Internal.postgres: false, clickhouse: true}))
  })

  it("preserves per-backend column names across the public config boundary", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`
type User {
  id: ID!
  userId: BigInt!
}
`,
      ~configYaml=`
name: column-names
storage:
  postgres:
    default: true
    column_name_format: snake_case
  clickhouse:
    default: true
    column_name_format: original
chains:
  - id: 1
    start_block: 0
`,
    )
    let user = config.userEntitiesByName->Dict.getUnsafe("User")
    let columnNames = switch user.table.fields->Array.getUnsafe(1) {
    | Table.Field(field) => (field.postgresDbName, field.clickhouseDbName)
    | _ => (None, None)
    }
    t.expect(columnNames).toEqual((Some("user_id"), None))
  })

  it("resolves per-entity ClickHouse table options from the storage directive", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`
type Transfer @storage(clickhouse: {
  partitionBy: "toYYYYMM(timestamp)",
  orderBy: ["timestamp"],
  ttl: "timestamp + INTERVAL 2 YEAR",
  skippingIndexes: [{ name: "idx_amount", expr: "amount", type: "minmax", granularity: 4 }]
}) {
  id: ID!
  timestamp: Timestamp!
  amount: BigInt!
}
`,
      ~configYaml=`
name: clickhouse-table-options
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
    )
    let transfer = config.userEntitiesByName->Dict.getUnsafe("Transfer")
    t.expect(transfer.storage).toEqual({
      Internal.postgres: false,
      clickhouse: true,
      clickhouseOptions: {
        partitionBy: "toYYYYMM(timestamp)",
        orderBy: ["timestamp"],
        ttl: "timestamp + INTERVAL 2 YEAR",
        skippingIndexes: [{name: "idx_amount", expr: "amount", type_: "minmax", granularity: 4}],
      },
    })
  })

  it("keeps a precision postgres can't hold on an entity stored only in clickhouse", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`
type Transfer @storage(clickhouse: true) {
  id: ID!
  amount: BigInt! @config(precision: 2000)
}
`,
      ~configYaml=`
name: clickhouse-only-precision
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
    )
    let transfer = config.userEntitiesByName->Dict.getUnsafe("Transfer")
    t.expect(transfer.storage).toEqual({Internal.postgres: false, clickhouse: true})
  })

  it("rejects a skipping index granularity past what a JavaScript int32 holds", t => {
    expectParseError(
      t,
      ~schema=`
type Transfer @storage(clickhouse: {
  skippingIndexes: [{ name: "idx_amount", expr: "amount", type: "minmax", granularity: 2147483648 }]
}) {
  id: ID!
  amount: BigInt!
}
`,
      `
name: clickhouse-granularity
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
      "schema.graphql:2:15: Invalid @storage directive on \`Transfer\`. \`clickhouse.skippingIndexes\` entry field \`granularity\` must be an integer from 1 to 2147483647, e.g. clickhouse: {skippingIndexes: [{name: \"idx_from\", expr: \"fromAddress\", type: \"bloom_filter(0.01)\", granularity: 4}]}.",
    )
  })
})

describe("config YAML interpolation errors", () => {
  it("reports missing variables from the explicit env map", t => {
    expectParseError(
      t,
      `
name: missing-env
chains:
  - id: 1
    rpc:
      url: \${MISSING_RPC_URL}
      for: sync
    start_block: 0
`,
      "Failed to interpolate variables into your config file. Environment variables are not present: MISSING_RPC_URL",
    )
  })

  it("reports invalid variable expressions", t => {
    expectParseError(
      t,
      `
name: invalid-env
chains:
  - id: 1
    rpc:
      url: \${My RPC URL}
      for: sync
    start_block: 0
`,
      "Failed to interpolate variables into your config file. Invalid environment variables are present: \"My RPC URL\"",
    )
  })

  it("reports unbalanced nested defaults", t => {
    expectParseError(
      t,
      `
name: invalid-env
chains:
  - id: 1
    rpc:
      url: \${MISSING:-\${FALLBACK}
      for: sync
    start_block: 0
`,
      "Failed to interpolate variables into your config file. Unbalanced '${' expression: ${MISSING:-${FALLBACK}\n      for: sync\n    start_block: 0\n",
    )
  })
})

describe("human config YAML errors", () => {
  [
    (
      "rejects malformed YAML",
      "name: [unterminated\n",
      "Failed to deserialize config. The config.yaml file is either not a valid yaml or the \"ecosystem\" field is not a string.: did not find expected ',' or ']' at line 2 column 1, while parsing a flow sequence at line 1 column 7",
    ),
    (
      "rejects a non-string ecosystem",
      `
name: wrong-ecosystem-type
ecosystem: {}
chains: []
`,
      "Failed to deserialize config. The config.yaml file is either not a valid yaml or the \"ecosystem\" field is not a string.: ecosystem: invalid type: map, expected a string at line 3 column 12",
    ),
    (
      "rejects an unsupported ecosystem",
      `
name: unsupported
ecosystem: cosmos
chains: []
`,
      "Failed to deserialize config. The ecosystem \"cosmos\" is not supported.",
    ),
    (
      "rejects unknown storage backends",
      `
name: unknown-storage
storage:
  postgres: true
  bigquery: true
chains:
  - id: 1
    start_block: 0
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown field \`bigquery\`, expected \`postgres\` or \`clickhouse\` at line 2 column 1",
    ),
    (
      "rejects unknown storage options",
      `
name: typo
storage:
  postgres: true
  clickhouse:
    defautl: true
chains:
  - id: 1
    start_block: 0
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown field \`defautl\`, expected \`default\` or \`column_name_format\` at line 2 column 1",
    ),
    (
      "rejects invalid column name formats",
      `
name: invalid-column-format
storage:
  postgres:
    column_name_format: kebab-case
chains:
  - id: 1
    start_block: 0
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: unknown variant \`kebab-case\`, expected \`original\` or \`snake_case\` at line 2 column 1",
    ),
    (
      "rejects a storage backend with the wrong value shape",
      `
name: invalid-storage-shape
storage:
  clickhouse: enabled
chains:
  - id: 1
    start_block: 0
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: invalid type: string \"enabled\", expected a boolean or an options object like \`{default: true}\` at line 2 column 1",
    ),
    (
      "rejects numeric separators instead of silently treating them as numbers",
      `
name: numeric-separator
chains:
  - id: 1
    start_block: 1_000
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: chains[0].start_block: invalid value: string \"1_000\", expected u64 or the string \"latest\" at line 5 column 18",
    ),
    (
      "rejects unknown SVM program fields",
      `
name: unknown-svm-field
ecosystem: svm
chains:
  - id: solana
    start_slot: 1
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    bogus_extra: true
    instructions: []
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0]: unknown field \`bogus_extra\`, expected one of \`name\`, \`program_id\`, \`idl\`, \`instructions\` at line 10 column 5",
    ),
    (
      // SVM registers handlers from the `handlers` directory alone.
      "rejects a per-program handler path on SVM",
      `
name: svm-program-handler
ecosystem: svm
chains:
  - id: solana
    start_slot: 1
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    handler: ./src/Handlers.ts
    instructions: []
`,
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0]: unknown field \`handler\`, expected one of \`name\`, \`program_id\`, \`idl\`, \`instructions\` at line 10 column 5",
    ),
  ]->Array.forEach(((name, yaml, message)) => {
    it(name, t => expectParseError(t, yaml, message))
  })
})

describe("system config validation errors", () => {
  let duplicateContractNamesMessage = "Duplicate contract names detected. All contract names must be unique across all networks, and are case-insensitive. For multichain indexing, consider using a global contract definition. More information is available at: https://docs.envio.dev/docs/HyperIndex/multichain-indexing"
  let fuelFiles = dict{"abis/greeter-abi.json": FuelAbiFixtures.greeter}

  // https://github.com/enviodev/hyperindex/issues/1894
  it("rejects Fuel chain contracts whose names differ only in case", t => {
    expectParseError(
      t,
      ~files=fuelFiles,
      `
name: fuel-case
ecosystem: fuel
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: NewGreeting
      - name: greeter
        address: 0xa9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: ClearGreeting
`,
      duplicateContractNamesMessage,
    )
  })

  // https://github.com/enviodev/hyperindex/issues/1894
  it("rejects a Fuel global contract and a chain contract whose names differ only in case", t => {
    expectParseError(
      t,
      ~files=fuelFiles,
      `
name: fuel-case
ecosystem: fuel
contracts:
  - name: Greeter
    abi_file_path: abis/greeter-abi.json
    events:
      - name: NewGreeting
chains:
  - id: 0
    start_block: 0
    contracts:
      - name: Greeter
        address: 0xb9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
      - name: greeter
        address: 0xa9bc445e5696c966dcf7e5d1237bd03c04e3ba6929bdaedfeebc7aae784c3a0b
        abi_file_path: abis/greeter-abi.json
        events:
          - name: ClearGreeting
`,
      duplicateContractNamesMessage,
    )
  })

  it("rejects two differently-named events that share a dispatch signature", t => {
    expectParseError(
      t,
      `
name: duplicate-event
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
        name: Transfer2
chains:
  - id: 1
    start_block: 0
`,
      `Failed parsing globally defined contract: Contract Token has two events the indexer can't tell apart: "Transfer" and "Transfer2". They match the same on-chain data, so the indexer can't decide which one a log belongs to. Please remove one of them.`,
    )
  })

  it("rejects a byte-identical duplicate event, pointing at removal", t => {
    expectParseError(
      t,
      `
name: duplicate-event
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
`,
      `Failed parsing globally defined contract: Contract Token defines the event "Transfer" more than once. Please remove the duplicate.`,
    )
  })

  it(
    "rejects two events with the same name but different signatures, suggesting the name alias",
    t => {
      expectParseError(
        t,
        `
name: overloaded-event
contracts:
  - name: Token
    events:
      - event: Transfer(address from)
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
`,
        `Failed parsing globally defined contract: Contract Token has two events named "Transfer". Give one of them a unique name with the "name" field so the generated code and the indexer's routing can tell them apart.`,
      )
    },
  )

  it("rejects an anonymous event without indexed params", t => {
    expectParseError(
      t,
      `
name: anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 sig, uint256 wad) anonymous
chains:
  - id: 1
    start_block: 0
`,
      `Failed parsing globally defined contract: Contract Vat has the anonymous event "LogNote" with no indexed parameters. An anonymous event's logs are selected by its first indexed parameter, which takes the place of the signature topic, so it needs at least one.`,
    )
  })

  it("rejects an anonymous event with more indexed params than a log has topics", t => {
    expectParseError(
      t,
      `
name: anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed a, bytes4 indexed b, bytes4 indexed c, bytes4 indexed d, bytes4 indexed e) anonymous
chains:
  - id: 1
    start_block: 0
`,
      `Failed parsing globally defined contract: Contract Vat has the anonymous event "LogNote" with 5 indexed parameters, but a log holds at most 4 topics.`,
    )
  })

  it("rejects a non-anonymous event with four indexed params", t => {
    expectParseError(
      t,
      `
name: too-many-indexed
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 indexed value, uint256 indexed nonce)
chains:
  - id: 1
    start_block: 0
`,
      `Failed parsing globally defined contract: Contract Token has the event "Transfer" with 4 indexed parameters, but a log holds at most 4 topics and the first is the event signature, so an event can index at most 3. Mark it anonymous if it is declared anonymous in Solidity.`,
    )
  })

  it(
    "rejects two anonymous events with the same name but different signatures, suggesting the name alias",
    t => {
      expectParseError(
        t,
        `
name: overloaded-anonymous-event
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed sig, uint256 wad) anonymous
      - event: LogNote(bytes4 indexed sig, address indexed guy) anonymous
chains:
  - id: 1
    start_block: 0
`,
        `Failed parsing globally defined contract: Contract Vat has two events named "LogNote". Give one of them a unique name with the "name" field so the generated code and the indexer's routing can tell them apart.`,
      )
    },
  )

  // Their registrations' `where` filters tell their logs apart.
  it("accepts anonymous events that share a signature", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: anonymous-events
contracts:
  - name: Vat
    events:
      - event: LogNote(bytes4 indexed sig, uint256 wad) anonymous
      - event: LogNote(bytes4 indexed sig, uint256 wad) anonymous
        name: OtherNote
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Vat
        address: "0x1111111111111111111111111111111111111111"
`,
    )
    t.expect((config->firstContract).events->Array.map(event => event.name)).toEqual([
      "LogNote",
      "OtherNote",
    ])
  })

  it("preserves the root cause from nested Rust error contexts", t => {
    expectParseError(
      t,
      `
name: missing-abi
contracts:
  - name: Token
    events:
      - event: Transfer
chains:
  - id: 1
    start_block: 0
`,
      "Failed parsing abi types for events in global contract Token: No abi file provided for event Transfer",
    )
  })

  it("rejects invalid Solidity types in inline event signatures", t => {
    expectParseError(
      t,
      `
name: invalid-event-type
contracts:
  - name: Token
    events:
      - event: MyEvent(uint69 value)
chains:
  - id: 1
    start_block: 0
`,
      "Failed parsing abi types for events in global contract Token: Failed to parse ABI type 'uint69' for event parameter 'value': Failed to parse leaf ABI type 'uint69': invalid size for type: uint69: invalid size for type: uint69",
    )
  })

  [
    (
      "rejects disabling Postgres",
      `
name: clickhouse-without-postgres
storage:
  postgres: false
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      "Postgres can't be disabled: it keeps the indexer's own state. To keep the entities in ClickHouse alone, set \`clickhouse: {default: true}\` in the \`storage\` config.",
    ),
    (
      "rejects end_block before start_block",
      `
name: invalid-block-range
chains:
  - id: 1
    start_block: 20
    end_block: 10
`,
      "The config has an end_block smaller than start_block for chain 1. end_block must be greater than or equal to start_block.",
    ),
    (
      "rejects two historical sync sources",
      `
name: duplicate-sync-source
chains:
  - id: 1
    hypersync_config:
      url: https://eth.hypersync.xyz
    rpc:
      url: https://eth.example.test
      for: sync
    start_block: 0
`,
      "Cannot define both hypersync_config and rpc as a data-source for historical sync at the same time, please choose only one option or set RPC to be a fallback. Read more in our docs https://docs.envio.dev/docs/configuration-file",
    ),
    (
      "rejects RPC URLs with a non-HTTP protocol",
      `
name: invalid-rpc-url
chains:
  - id: 999999
    rpc:
      url: ftp://rpc.example.test
      for: sync
    start_block: 0
`,
      "The RPC url \"ftp://rpc.example.test\" is incorrect format. The RPC url needs to start with either http:// or https://",
    ),
    (
      "rejects WebSocket URLs with a non-WebSocket protocol",
      `
name: invalid-websocket-url
chains:
  - id: 999999
    rpc:
      url: https://rpc.example.test
      ws: https://rpc.example.test/ws
      for: sync
    start_block: 0
`,
      "The WebSocket URL \"https://rpc.example.test/ws\" is in incorrect format. Expected wss:// or ws:// protocol.",
    ),
    (
      "rejects HyperSync URLs with a non-HTTP protocol",
      `
name: invalid-hypersync-url
chains:
  - id: 999999
    hypersync_config:
      url: ftp://hypersync.example.test
    start_block: 0
`,
      "The HyperSync URL \"ftp://hypersync.example.test\" is in incorrect format. The URL needs to start with either http:// or https://",
    ),
    (
      "rejects unknown chains without an explicit sync source",
      `
name: missing-evm-source
chains:
  - id: 999999
    start_block: 0
`,
      "Failed to automatically find HyperSync endpoint for the chain 999999. If the chain is supported by HyperSync, provide the endpoint manually:\n\nchains:\n  - id: 999999\n    hypersync_config:\n      url: https://999999.hypersync.xyz\n\nOr use an RPC endpoint for historical sync:\n\nchains:\n  - id: 999999\n    rpc:\n      url: https://your-rpc-endpoint\n      for: sync\n\nRead more: https://docs.envio.dev/docs/HyperIndex/config-schema-reference#def-hypersyncconfig",
    ),
    (
      "rejects duplicate transaction field selections",
      `
name: duplicate-transaction-fields
field_selection:
  transaction_fields: [hash, hash]
chains:
  - id: 1
    start_block: 0
`,
      "transaction_fields selection contains the following duplicates: hash",
    ),
    (
      "rejects duplicate block field selections",
      `
name: duplicate-block-fields
field_selection:
  block_fields: [parentHash, parentHash]
chains:
  - id: 1
    start_block: 0
`,
      "block_fields selection contains the following duplicates: parentHash",
    ),
    (
      "rejects duplicate contract names case-insensitively",
      `
name: duplicate-contracts
contracts:
  - name: Token
    events:
      - event: Transfer()
  - name: token
    events:
      - event: Approval()
chains:
  - id: 1
    start_block: 0
`,
      "Duplicate contract names detected. All contract names must be unique across all networks, and are case-insensitive. For multichain indexing, consider using a global contract definition. More information is available at: https://docs.envio.dev/docs/HyperIndex/multichain-indexing",
    ),
    (
      "rejects local contract references without a global definition",
      `
name: missing-global-contract
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Missing
        address: "0x0000000000000000000000000000000000000001"
`,
      "Failed to parse contract 'Missing' for the network '1'. If you use a global contract definition, please verify that the name reference is correct.",
    ),
    (
      "rejects duplicate chain ids",
      `
name: duplicate-chain-id
chains:
  - id: 1
    start_block: 0
  - id: 1
    start_block: 100
`,
      "Chain 1 appears twice under `chains` in config.yaml (items 1 and 2). Each chain can be listed only once: keep one of the two items and move anything only the other one configures, such as its contracts, into it.",
    ),
    (
      "rejects unsupported Fuel network ids without an explicit endpoint",
      `
name: unsupported-fuel-network
ecosystem: fuel
chains:
  - id: 42
    start_block: 0
`,
      "Fuel network id 42 is not supported",
    ),
    (
      "rejects contract names that are invalid identifiers",
      `
name: invalid-contract-name
contracts:
  - name: Has-Hyphen
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
`,
      "The config contains invalid characters for contract names: \"Has-Hyphen\". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.",
    ),
    (
      "rejects reserved contract names",
      `
name: reserved-contract-name
contracts:
  - name: constructor
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 0
`,
      "The config contains reserved words for contract names: \"constructor\". They are used for the generated code and must be valid identifiers, containing only alphanumeric characters and underscores.",
    ),
    (
      "rejects configs where every chain is skipped",
      `
name: all-skipped
chains:
  - id: 1
    skip: true
    start_block: 0
  - id: 137
    skip: true
    start_block: 0
`,
      "Failed serializing config: All chains are skipped. At least one chain must be active to run the indexer.",
    ),
  ]->Array.forEach(((name, yaml, message)) => {
    it(name, t => expectParseError(t, yaml, message))
  })
})

describe("config YAML success cases", () => {
  it("allows distinct events on one contract and the same event across contracts", t => {
    // Distinct signatures on one contract are fine, and the same event on two
    // different contracts is allowed — routing scopes matches by contract.
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: distinct-and-cross-contract-events
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
  - name: ERC721
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
      - name: ERC721
        address: "0x2222222222222222222222222222222222222222"
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(chain.contracts->Array.length).toBe(2)
  })

  it("allows two same-named overloads once a name alias disambiguates them", t => {
    // Two events resolving to the name "Transfer" would clash, but the alias on
    // one gives them distinct names (and their signatures differ, so no dispatch
    // collision either).
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: aliased-overload
contracts:
  - name: Token
    events:
      - event: Transfer(address from)
        name: TransferSimple
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        address: "0x1111111111111111111111111111111111111111"
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let contract = chain.contracts->Array.getUnsafe(0)
    t.expect(contract.events->Array.map(e => e.name)).toEqual(["TransferSimple", "Transfer"])
  })

  it("parses a minimal Fuel config through the public boundary", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: fuel-config
ecosystem: fuel
chains:
  - id: 0
    start_block: 7
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(config.ecosystem.name).toEqual(Ecosystem.Fuel)
    t.expect((chain.id->ChainId.toString, chain.startBlock)).toEqual(("0", Config.Block(7)))
  })

  it("parses a minimal SVM config through the public boundary", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: svm-config
ecosystem: svm
chains:
  - id: solana
    rpc: https://solana.example.test
    start_slot: 8
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(config.ecosystem.name).toEqual(Ecosystem.Svm)
    t.expect((chain.id->ChainId.toString, chain.startBlock)).toEqual(("7565164", Config.Block(8)))
  })

  it("validates event field selections against only the chain that uses them", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: mixed-sync-sources
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: HyperOnly
        events:
          - event: Transfer()
            field_selection:
              transaction_fields: [accessList]
  - id: 999999
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
    contracts:
      - name: RpcOnly
        events:
          - event: Ping()
`,
    )
    t.expect(config.chainMap->ChainMap.values->Array.length).toBe(2)
  })

  it("allows a global contract with HyperSync-only fields when unrelated chains use RPC", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: mixed-global-contract
contracts:
  - name: HyperOnly
    events:
      - event: Transfer()
        field_selection:
          transaction_fields: [accessList]
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: HyperOnly
  - id: 999999
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 0
`,
    )
    t.expect(config.chainMap->ChainMap.values->Array.length).toBe(2)
  })

  it("removes skipped chains from runtime config", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: chain-options
chains:
  - id: 1
    skip: true
    start_block: 1000
  - id: 137
    start_block: 2000
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    t.expect(config.chainMap->ChainMap.values->Array.length).toBe(1)
    t.expect(chain.id->ChainId.toString).toBe("137")
    t.expect(chain.startBlock).toEqual(Config.Block(2000))
  })

  it("normalizes trailing slashes in HyperSync URLs", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: hypersync-url
chains:
  - id: 1
    hypersync_config:
      url: https://eth.hypersync.xyz//
    start_block: 0
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    switch chain.sourceConfig {
    | Config.EvmSourceConfig({hypersync: Some({url})}) =>
      t.expect(url).toBe("https://eth.hypersync.xyz")
    | _ => t.expect("unexpected source").toBe("EVM HyperSync source")
    }
  })

  it("parses nested Hardhat ABI objects from virtual files", t => {
    let files = dict{
      "artifacts/Token.json": `{"contractName":"Token","abi":[{"type":"event","name":"Transfer","inputs":[],"anonymous":false}]}`,
    }
    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~configYaml=`
name: nested-abi
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        abi_file_path: artifacts/Token.json
        events:
          - event: Transfer
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let contract = chain.contracts->Array.getUnsafe(0)
    let event = contract.events->Array.getUnsafe(0)
    t.expect(event.name).toBe("Transfer")
  })

  it("accepts user event signatures with prefixes, tuple spacing, and trailing semicolons", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: event-signature-formatting
contracts:
  - name: Shop
    events:
      - event: event AddShopItems((uint128 ,uint16,uint16 ,uint16,uint16,bool)[] shopItems, uint256 indexed globalEventId);
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Shop
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let contract = chain.contracts->Array.getUnsafe(0)
    let event = contract.events->Array.getUnsafe(0)
    t.expect(event.name).toBe("AddShopItems")
  })

  it("uses explicit schema text even when YAML names a nonexistent schema path", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~schema=`type Token { id: ID! }`,
      ~configYaml=`
name: explicit-schema
schema: ./does-not-exist.graphql
chains:
  - id: 1
    start_block: 0
`,
    )
    t.expect(config.userEntitiesByName->Dict.has("Token")).toBe(true)
  })

  it("resolves per-contract start blocks and leaves unset ones to the chain default", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: per-contract-start-block
contracts:
  - name: Early
    events:
      - event: Transfer()
  - name: Late
    events:
      - event: Transfer()
  - name: Default
    events:
      - event: Transfer()
chains:
  - id: 1
    start_block: 1000
    contracts:
      - name: Early
        address: "0x1111111111111111111111111111111111111111"
        start_block: 500
      - name: Late
        address: "0x2222222222222222222222222222222222222222"
        start_block: 1500
      - name: Default
        address: "0x3333333333333333333333333333333333333333"
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let byName = chain.contracts->Array.toSorted((a, b) => String.compare(a.name, b.name))
    t.expect(byName->Array.map(c => (c.name, c.startBlock))).toEqual([
      ("Default", None),
      ("Early", Some(500)),
      ("Late", Some(1500)),
    ])
  })

  it("keeps a contract with no address for dynamic registration", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: factory-and-dynamic
contracts:
  - name: Factory
    events:
      - event: PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)
  - name: Pool
    events:
      - event: Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Factory
        address: "0x1F98431c8aD98523631AE4a59f267346ea31F984"
      - name: Pool
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let byName = chain.contracts->Array.toSorted((a, b) => String.compare(a.name, b.name))
    t.expect(byName->Array.map(c => (c.name, c.addresses->Array.length))).toEqual([
      ("Factory", 1),
      ("Pool", 0),
    ])
  })
})

describe("SVM config validation errors", () => {
  let prefix = `
name: svm-validation
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
`

  // One `swap` instruction of one program, with the body under test.
  let instruction = body =>
    prefix ++
    `        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - name: swap
              discriminator: "0x09"` ++
    body ++ "\n"

  [
    (
      "rejects invalid program ids",
      prefix ++ `
        - name: Program
          program_id: not_a_pubkey
          instructions: []
`,
      "Program \"Program\" has an invalid program_id \"not_a_pubkey\": must be a base58-encoded 32-byte Solana pubkey",
    ),
    (
      "rejects base58 program ids that do not decode to 32 bytes",
      prefix ++ `
        - name: Program
          program_id: 111111111111111111111111111111111
          instructions: []
`,
      "Program \"Program\" has an invalid program_id \"111111111111111111111111111111111\": must be a base58-encoded 32-byte Solana pubkey",
    ),
    (
      "rejects duplicate instruction names",
      prefix ++ `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "0x0f"}
            - {name: Transfer, discriminator: "0x21"}
`,
      "Program \"Program\" declares the instruction \"Transfer\" more than once",
    ),
    (
      "rejects a discriminator that does not carry the 0x prefix",
      prefix ++ `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "21"}
`,
      "instruction \"Transfer\" in program \"Program\": discriminator \"21\" must be written as 0x-prefixed hex. Write \"0x\" to match every instruction of the program",
    ),
    (
      "rejects a discriminator with a partial byte",
      prefix ++ `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: Transfer, discriminator: "0x012"}
`,
      "instruction \"Transfer\" in program \"Program\": discriminator \"0x012\" must be a whole number of bytes (an even count of hex digits after the \`0x\` prefix), got 3 digits. Write \"0x\" to match every instruction of the program.",
    ),
    (
      "rejects a program name that is not an identifier",
      prefix ++ `
        - name: my-program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions: []
`,
      "a program name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'my-program'",
    ),
    (
      "rejects an instruction name that is not an identifier",
      prefix ++ `
        - name: Program
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: "transfer!", discriminator: "0x0f"}
`,
      "Program 'Program': an instruction name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'transfer!'",
    ),
    (
      "rejects `defined`, which has no registry to resolve against",
      instruction(`
              accounts: []
              args:
                - {name: side, type: {defined: Side}}`),
      "Program 'Program', instruction 'swap': args.side: 'defined' is not supported in config.yaml: declare the type inline with 'struct' or 'enum', or take the instruction from an 'idl'",
    ),
    (
      "rejects `defined` nested inside a composite",
      instruction(`
              accounts: []
              args:
                - {name: sides, type: {vec: {option: {defined: Side}}}}`),
      "Program 'Program', instruction 'swap': args.sides.vec.option: 'defined' is not supported in config.yaml: declare the type inline with 'struct' or 'enum', or take the instruction from an 'idl'",
    ),
    (
      "rejects a nested option, which decodes ambiguously",
      instruction(`
              accounts: []
              args:
                - {name: maybe, type: {option: {option: u64}}}`),
      "Program 'Program', instruction 'swap': args.maybe.option: a nested 'option' is not supported: Borsh tags each level with one byte, so Some(None) and None would decode the same",
    ),
    (
      "rejects duplicate arg names",
      instruction(`
              accounts: []
              args:
                - {name: amount, type: u64}
                - {name: amount, type: string}`),
      "Program 'Program', instruction 'swap': args: 'amount' is declared more than once",
    ),
    (
      "rejects duplicate field names inside a struct",
      instruction(`
              accounts: []
              args:
                - {name: pair, type: {struct: [{name: a, type: u64}, {name: a, type: u64}]}}`),
      "Program 'Program', instruction 'swap': args.pair.struct: 'a' is declared more than once",
    ),
    (
      "rejects an arg name that is not an identifier",
      instruction(`
              accounts: []
              args:
                - {name: "a-b", type: u64}`),
      "Program 'Program', instruction 'swap': args: an arg name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'a-b'",
    ),
    (
      "rejects an empty arg name",
      instruction(`
              accounts: []
              args:
                - {name: "", type: u64}`),
      "Program 'Program', instruction 'swap': args: an arg name must be an identifier: letters, digits and underscores only, not starting with a digit, got ''",
    ),
    (
      "rejects an empty enum, which no tag can select",
      instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: []}}`),
      "Program 'Program', instruction 'swap': args.side.enum: an enum needs at least one variant",
    ),
    (
      "rejects duplicate enum variant names",
      instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: [{name: Bid}, {name: Bid}]}}`),
      "Program 'Program', instruction 'swap': args.side.enum: 'Bid' is declared more than once",
    ),
    (
      "rejects an enum variant name that is not an identifier",
      instruction(`
              accounts: []
              args:
                - {name: side, type: {enum: [{name: "Bid/Ask"}]}}`),
      "Program 'Program', instruction 'swap': args.side.enum: a variant name must be an identifier: letters, digits and underscores only, not starting with a digit, got 'Bid/Ask'",
    ),
    (
      "rejects more enum variants than a one-byte tag can address",
      instruction(
        `
              accounts: []
              args:
                - {name: side, type: {enum: [` ++
        Array.make(~length=257, 0)
        ->Array.mapWithIndex((_, i) => `{name: V${i->Int.toString}}`)
        ->Array.join(", ") ++ `]}}`,
      ),
      "Program 'Program', instruction 'swap': args.side.enum: 257 variants is more than the 256 a one-byte Borsh tag can address",
    ),
    (
      "rejects an array longer than the decoder will preallocate",
      instruction(`
              accounts: []
              args:
                - {name: big, type: {array: [u64, 65537]}}`),
      "Program 'Program', instruction 'swap': args.big.array: 65537 elements is more than the 65536 an array may declare",
    ),
    (
      "names the primitive it could not read",
      instruction(`
              accounts: []
              args:
                - {name: amount, type: u46}`),
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0].args[0].type: unknown type 'u46', expected one of bool, u8, u16, u32, u64, u128, i8, i16, i32, i64, i128, f32, f64, string, bytes, pubkey, publicKey, or a composite such as {vec: u8}, {option: pubkey}, {array: [u8, 32]}, {struct: [...]}, {enum: [...]} at line 15 column 40",
    ),
    (
      "names the composite it could not read",
      instruction(`
              accounts: []
              args:
                - {name: amount, type: {set: u64}}`),
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0].args[0].type: unknown composite type 'set', expected one of option, vec, array, struct, enum at line 15 column 40",
    ),
  ]->Array.forEach(((name, yaml, message)) => {
    it(name, t => expectParseError(t, yaml, message))
  })

  // Svm generates no ReScript, so a name only has to be an identifier the
  // generated TypeScript can carry.
  it("accepts program and instruction names that ReScript reserves", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=prefix ++ `        - name: type
          program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
          instructions:
            - {name: switch, discriminator: "0x0f"}
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    let contract = chain.contracts->Array.getUnsafe(0)
    t.expect((contract.name, contract.events->Array.map(e => e.name))).toEqual(("Type", ["switch"]))
  })

  it("rejects duplicate program names", t => {
    expectParseError(
      t,
      `
name: duplicate-programs
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
  - id: solana-devnet
    start_slot: 0
programs:
  - name: Shared
    program_id:
      solana: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
      solana-devnet: _
    instructions: []
  - name: shared
    program_id:
      solana: _
      solana-devnet: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
      "Duplicate program names detected. All program names must be unique and are case-insensitive.",
    )
  })

  it("derives the HyperSync endpoint from a known SVM cluster id", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: derived-svm-endpoint
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
  - id: solana-devnet
    start_slot: 0
programs:
  - name: Mainnet
    program_id:
      solana: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
      solana-devnet: _
    instructions: []
  - name: Devnet
    program_id:
      solana: _
      solana-devnet: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
    )
    t.expect(
      config.chainMap
      ->ChainMap.values
      ->Array.map(
        chain => (
          chain.id->ChainId.toString,
          switch chain.sourceConfig {
          | Config.SvmSourceConfig({hypersync: {url}}) => url
          | _ => "unexpected source"
          },
        ),
      ),
    ).toEqual([
      ("7565164", "https://solana.hypersync.xyz"),
      ("7565165", "https://solana-devnet.hypersync.xyz"),
    ])
  })

  it("keeps an explicit HyperSync URL over the derived one", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: explicit-svm-endpoint
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
    hypersync_config:
      url: https://custom.hypersync.test
programs:
  - name: Mainnet
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
    )
    let chain = config.chainMap->ChainMap.values->Array.getUnsafe(0)
    switch chain.sourceConfig {
    | Config.SvmSourceConfig({hypersync: {url}}) =>
      t.expect(url).toBe("https://custom.hypersync.test")
    | _ => t.expect("unexpected source").toBe("SVM HyperSync source")
    }
  })

  it("requires an explicit HyperSync URL for an unknown SVM cluster id", t => {
    expectParseError(
      t,
      `
name: unknown-svm-cluster
ecosystem: svm
chains:
  - id: 42
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions: []
`,
      "Chain 42 has no default HyperSync endpoint. Set \`hypersync_config.url\` explicitly, or use the \`solana\` / \`solana-devnet\` chain id.",
    )
  })
})

describe("schema validation errors through config YAML", () => {
  let baseYaml = `
name: schema-validation
chains:
  - id: 1
    start_block: 0
`

  [
    (
      "rejects entities without an id field",
      `
type Token {
  value: BigInt!
}
`,
      "schema.graphql:2:1: No 'id' field found on entity Token. Please add an 'id' field to your entity.",
    ),
    (
      "rejects duplicate fields",
      `
type Token {
  id: ID!
  value: BigInt!
  value: String!
}
`,
      "schema.graphql:2:1: Found fields with duplicate names on Entity Token: 'value'",
    ),
    (
      "rejects an index that references a missing field",
      `
type Token @index(fields: ["missing"]) {
  id: ID!
}
`,
      `schema.graphql:2:12: Invalid \`@index\` on \`Token\`: \`missing\` is not a column of the entity.
  The entity declares no columns besides \`id\`.`,
    ),
    (
      "rejects unknown storage directive arguments",
      `
type Token @storage(redis: true) {
  id: ID!
}
`,
      "schema.graphql:2:12: Invalid @storage directive on \`Token\`. Unknown argument \`redis\`. Expected args from {postgres, clickhouse}: \`postgres\` takes a boolean, \`clickhouse\` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: \"toYYYYMM(timestamp)\", orderBy: [\"timestamp\"], ttl: \"timestamp + INTERVAL 2 YEAR\"}).",
    ),
    (
      "rejects entities routed to a disabled backend",
      `
type Token @storage(postgres: true, clickhouse: true) {
  id: ID!
}
`,
      "Schema validation failed:\n\nEntities using storages not enabled in config.yaml:\n  - \`Token\` uses \`clickhouse\`, but \`clickhouse\` is not enabled.\n\nFixes:\n  - Remove the unsupported storage from @storage on these entities, or enable it under \`storage:\` in config.yaml.",
    ),
    (
      "rejects fields that use derivedFrom and index together",
      `
type Token {
  id: ID!
  owner: String @derivedFrom(field: "tokens") @index
}
`,
      "schema.graphql:4:3: Failed parsing field owner on entity Token: A field cannot be both @derivedFrom and @index: owner",
    ),
    (
      "rejects id fields with an index directive",
      `
type Token {
  id: ID! @index
}
`,
      "schema.graphql:3:3: Failed parsing field id on entity Token: The field 'id' or 'ID' cannot be indexed or derivedFrom. Please remove the @index or @derivedFrom directive from field id",
    ),
    (
      "rejects duplicate derivedFrom directives",
      `
type Token {
  id: ID!
  owner: String @derivedFrom(field: "one") @derivedFrom(field: "two")
}
`,
      "schema.graphql:4:3: Failed parsing field owner on entity Token: Cannot use more than one of the same directive on field owner",
    ),
    (
      "rejects duplicate field index directives",
      `
type Token {
  id: ID!
  value: String @index @index
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: Cannot use more than one of the same directive on field value",
    ),
    (
      "rejects duplicate entity index definitions",
      `
type Token @index(fields: ["value"]) @index(fields: ["value"]) {
  id: ID!
  value: String!
}
`,
      `schema.graphql:2:38: Invalid \`@index\` on \`Token\`: the index over \`value\` is declared twice.
  Remove the duplicate \`@index\` directive.`,
    ),
    (
      "rejects indexing a field both directly and from the entity",
      `
type Token @index(fields: ["value"]) {
  id: ID!
  value: String! @index
}
`,
      `schema.graphql:2:12: Invalid \`@index\` on \`Token\`: \`value\` is already marked \`@index\` on the field.
  Keep one of them: the \`@index\` on the field, or \`@index(fields: ["value"])\` on the entity.`,
    ),
    (
      "rejects indexing a derived field from the entity",
      `
type User @index(fields: ["tokens"]) {
  id: ID!
  tokens: [Token!]! @derivedFrom(field: "owner")
}
type Token {
  id: ID!
  owner: User!
}
`,
      `schema.graphql:2:11: Invalid \`@index\` on \`User\`: \`tokens\` is a @derivedFrom field, which has no column.
  Use a stored field instead.`,
    ),
    (
      "rejects invalid index directions",
      `
type Token @index(fields: [["value", "SIDEWAYS"]]) {
  id: ID!
  value: String!
}
`,
      "schema.graphql:2:12: Invalid `@index` on `Token`: Failed to get fields in index: Index direction must be \"ASC\" or \"DESC\", got \"SIDEWAYS\"",
    ),
    (
      "rejects malformed directional index entries",
      `
type Token @index(fields: [["value", "DESC", "extra"]]) {
  id: ID!
  value: String!
}
`,
      "schema.graphql:2:12: Invalid `@index` on `Token`: Failed to get fields in index: Index field with direction must be a list of exactly 2 elements: [\"fieldName\", \"ASC\" or \"DESC\"]. Got 3 elements.",
    ),
    (
      "rejects config directives on unsupported scalar types",
      `
type Token {
  id: ID!
  value: String @config(precision: 76)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive is only applicable to BigInt and BigDecimal scalar types. Field 'value'",
    ),
    (
      "rejects unknown BigInt config arguments",
      `
type Token {
  id: ID!
  value: BigInt @config(scale: 2)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigInt should only have a 'precision' parameter. Unknown parameter 'scale'. Field 'value'",
    ),
    (
      "rejects unknown BigDecimal config arguments",
      `
type Token {
  id: ID!
  value: BigDecimal @config(precision: 20, scale: 2, rounding: 1)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigDecimal should only have 'precision' and 'scale' parameters. Unknown parameter(s) 'rounding'. Field 'value'",
    ),
    (
      "requires both BigDecimal config arguments",
      `
type Token {
  id: ID!
  value: BigDecimal @config(precision: 20)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: The config directive on a BigDecimal must have both 'precision' and 'scale' parameters. Field 'value'",
    ),
    (
      "rejects a BigInt precision past 32 bits",
      `
type Token {
  id: ID!
  value: BigInt @config(precision: 4294967306)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: Parsing precision.digits directive on BigInt field with field name value: Value must be an integer from 0 to 2147483647, got 4294967306",
    ),
    (
      "rejects a BigInt precision past what a JavaScript int32 holds",
      `
type Token {
  id: ID!
  value: BigInt @config(precision: 2147483648)
}
`,
      "schema.graphql:4:3: Failed parsing field value on entity Token: Parsing precision.digits directive on BigInt field with field name value: Value must be an integer from 0 to 2147483647, got 2147483648",
    ),
    (
      "rejects non-boolean storage arguments",
      `
type Token @storage(postgres: "yes") {
  id: ID!
}
`,
      "schema.graphql:2:12: Invalid @storage directive on \`Token\`. Argument \`postgres\` must be a boolean. Expected args from {postgres, clickhouse}: \`postgres\` takes a boolean, \`clickhouse\` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: \"toYYYYMM(timestamp)\", orderBy: [\"timestamp\"], ttl: \"timestamp + INTERVAL 2 YEAR\"}).",
    ),
    (
      "rejects duplicate storage directives",
      `
type Token @storage(postgres: true) @storage(clickhouse: true) {
  id: ID!
}
`,
      "schema.graphql:2:37: Invalid @storage directive on \`Token\`. Only one @storage directive is allowed per entity. Expected args from {postgres, clickhouse}: \`postgres\` takes a boolean, \`clickhouse\` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: \"toYYYYMM(timestamp)\", orderBy: [\"timestamp\"], ttl: \"timestamp + INTERVAL 2 YEAR\"}).",
    ),
    (
      "rejects duplicate storage arguments",
      `
type Token @storage(postgres: true, postgres: false) {
  id: ID!
}
`,
      "schema.graphql:2:12: Invalid @storage directive on \`Token\`. Argument \`postgres\` is specified more than once. Expected args from {postgres, clickhouse}: \`postgres\` takes a boolean, \`clickhouse\` takes a boolean or a table options object, e.g. @storage(postgres: true, clickhouse: true) or @storage(clickhouse: {partitionBy: \"toYYYYMM(timestamp)\", orderBy: [\"timestamp\"], ttl: \"timestamp + INTERVAL 2 YEAR\"}).",
    ),
    (
      "rejects storage directives that disable every backend",
      `
type Token @storage(postgres: false, clickhouse: false) {
  id: ID!
}
`,
      "schema.graphql:2:12: @storage on \`Token\` enables no storage. At least one of {postgres, clickhouse} must be true.",
    ),
    (
      "rejects unknown clickhouse table options",
      `
type Token @storage(clickhouse: {indexGranularity: 1024}) {
  id: ID!
}
`,
      "schema.graphql:2:12: Invalid @storage directive on \`Token\`. Unknown \`clickhouse\` option \`indexGranularity\`. Expected options from {partitionBy, orderBy, ttl, skippingIndexes}, e.g. clickhouse: {partitionBy: \"toYYYYMM(timestamp)\", orderBy: [\"timestamp\"], ttl: \"timestamp + INTERVAL 2 YEAR\"}.",
    ),
    (
      "rejects empty storage directives",
      `
type Token @storage {
  id: ID!
}
`,
      "schema.graphql:2:12: @storage on \`Token\` enables no storage. At least one of {postgres, clickhouse} must be true.",
    ),
    (
      // Entities are exposed on the handler context under their capitalized
      // name, so two entities differing only in first-letter case collide.
      "rejects entity names that collide when capitalized",
      `
type user { id: ID! }
type User { id: ID! }
`,
      "Schema contains entities whose names collide when capitalized. Each entity is exposed on the handler context under its capitalized name, so these must be unique: User (from User, user)",
    ),
    (
      // The test indexer buckets a batch's changes in a dict keyed by entity
      // name, and a plain object answers `constructor` from its prototype — so
      // the bucket comes back as `Object` and the write throws on a missing
      // `sets` array.
      "rejects an entity named like an Object prototype key",
      `
type constructor { id: ID! }
`,
      "Schema contains the following reserved keywords: constructor",
    ),
    (
      "rejects an entity named toString",
      `
type toString { id: ID! }
`,
      "Schema contains the following reserved keywords: toString",
    ),
    (
      "rejects an entity named hasOwnProperty",
      `
type hasOwnProperty { id: ID! }
`,
      "Schema contains the following reserved keywords: hasOwnProperty",
    ),
  ]->Array.forEach(((name, schema, message)) => {
    it(name, t => expectParseError(t, ~schema, baseYaml, message))
  })

  it("rejects entities without a storage route when no backend is a default", t => {
    expectParseError(
      t,
      ~schema=`
type Zebra { id: ID! }
type Apple { id: ID! }
type Mango { id: ID! }
`,
      `
name: missing-storage-route
storage:
  postgres:
    default: false
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nEntities with no storage backend (no @storage directive, and no backend is marked \`default: true\` in config.yaml):\n  - Apple\n  - Mango\n  - Zebra\n\nFixes:\n  - Set \`default: true\` on a backend under \`storage:\` in config.yaml to include these entities automatically. Example:\n      storage:\n        postgres:\n          default: true\n  - Or add @storage(postgres: true) and/or @storage(clickhouse: true) to the entities listed above. Example:\n      type Apple @storage(postgres: true) { ... }",
    )
  })

  it("rejects snake_case column collisions", t => {
    expectParseError(
      t,
      ~schema=`
type Token {
  id: ID!
  tokenId: BigInt!
  token_id: BigInt!
}
`,
      `
name: column-collision
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nMultiple entity fields map to the same database column:\n  - \`Token\`: fields \`tokenId\`, \`token_id\` all map to the \"token_id\" column.\n\nFixes:\n  - Rename the conflicting fields in schema.graphql so they map to distinct columns. Note that entity reference fields get an \`_id\` suffix, and \`column_name_format: snake_case\` converts field names to snake_case.",
    )
  })

  it("rejects nullable arrays on ClickHouse-backed entities", t => {
    expectParseError(
      t,
      ~schema=`
type Token @storage(postgres: true, clickhouse: true) {
  id: ID!
  tags: [String!]
}
`,
      `
name: nullable-clickhouse-array
storage:
  postgres: true
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nNullable array fields are not supported by ClickHouse storage:\n  - \`Token.tags\` has type \`[String!]\`\n\nFixes:\n  - Make the field required and explicitly set an empty array instead of null. For example, change the type from \`[String!]\` to \`[String!]!\` in schema.graphql, and assign \`[]\` instead of \`null\`/\`undefined\` in your handlers.",
    )
  })

  [
    (
      "rejects reference columns colliding under original naming",
      `
type Token { id: ID! }
type Transfer {
  id: ID!
  token: Token!
  token_id: BigInt!
}
`,
      `
name: reference-column-collision
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nMultiple entity fields map to the same database column:\n  - \`Transfer\`: fields \`token\`, \`token_id\` all map to the \"token_id\" column.\n\nFixes:\n  - Rename the conflicting fields in schema.graphql so they map to distinct columns. Note that entity reference fields get an \`_id\` suffix, and \`column_name_format: snake_case\` converts field names to snake_case.",
    ),
    (
      "rejects reference columns colliding under snake_case naming",
      `
type Token { id: ID! }
type Transfer {
  id: ID!
  token: Token!
  tokenId: BigInt!
}
`,
      `
name: snake-reference-column-collision
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nMultiple entity fields map to the same database column:\n  - \`Transfer\`: fields \`token\`, \`tokenId\` all map to the \"token_id\" column.\n\nFixes:\n  - Rename the conflicting fields in schema.graphql so they map to distinct columns. Note that entity reference fields get an \`_id\` suffix, and \`column_name_format: snake_case\` converts field names to snake_case.",
    ),
    (
      "rejects columns using the reserved envio prefix after snake_case conversion",
      `
type Token {
  id: ID!
  envioChange: BigInt!
}
`,
      `
name: reserved-column
storage:
  postgres:
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nEntity fields that would create database columns with the reserved \`envio_\` prefix:\n  - \`Token.envioChange\` maps to the \"envio_change\" column.\n\nFixes:\n  - Rename the listed fields in schema.graphql. Column names starting with \`envio_\` are reserved for internal indexer columns (eg \`envio_change\` in entity history tables).",
    ),
    (
      "rejects columns using the reserved envio prefix with original naming",
      `
type Token {
  id: ID!
  envio_checkpoint_id: BigInt!
}
`,
      `
name: reserved-column
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nEntity fields that would create database columns with the reserved \`envio_\` prefix:\n  - \`Token.envio_checkpoint_id\` maps to the \"envio_checkpoint_id\" column.\n\nFixes:\n  - Rename the listed fields in schema.graphql. Column names starting with \`envio_\` are reserved for internal indexer columns (eg \`envio_change\` in entity history tables).",
    ),
    (
      "rejects Postgres column names longer than 63 characters",
      `
type Token {
  id: ID!
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: BigInt!
}
`,
      `
name: long-column
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nEntity fields that would create database column names longer than 63 characters (Postgres truncates longer identifiers, which can cause collisions and broken GraphQL field mappings):\n  - \`Token.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\` maps to the \"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\" column (64 characters).\n\nFixes:\n  - Shorten the listed fields in schema.graphql so the resulting column names fit within 63 characters.",
    ),
    (
      "applies collision checks when only ClickHouse uses snake_case",
      `
type Token {
  id: ID!
  tokenId: BigInt!
  token_id: BigInt!
}
`,
      `
name: clickhouse-column-collision
storage:
  postgres:
    default: true
    column_name_format: original
  clickhouse:
    default: true
    column_name_format: snake_case
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nMultiple entity fields map to the same database column:\n  - \`Token\`: fields \`tokenId\`, \`token_id\` all map to the \"token_id\" column.\n\nFixes:\n  - Rename the conflicting fields in schema.graphql so they map to distinct columns. Note that entity reference fields get an \`_id\` suffix, and \`column_name_format: snake_case\` converts field names to snake_case.",
    ),
    (
      "rejects a derivedFrom pointing at an entity that isn't in postgres",
      `
type Trader @storage(postgres: true) {
  id: ID!
  orders: [Order!]! @derivedFrom(field: "trader")
}
type Order @storage(clickhouse: true) {
  id: ID!
  trader: Trader!
}
`,
      `
name: cross-storage-relationship
storage:
  postgres: true
  clickhouse: true
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\n@derivedFrom relationships between entities that don't share the postgres storage:\n  - \`Trader\`.\`orders\` derives from \`Order\`, which is not stored in postgres.\n\nFixes:\n  - Add postgres to the @storage directive of the referenced entities, or\n  - Remove the @derivedFrom fields listed above.",
    ),
    (
      "rejects a precision or scale postgres can't hold",
      `
type Token {
  id: ID!
  supply: BigInt! @config(precision: 2000)
  price: BigDecimal! @config(precision: 0, scale: 0)
  rate: BigDecimal! @config(precision: 10, scale: 1001)
}
`,
      `
name: postgres-precision
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nNumeric fields postgres can't hold:\n  - \`Token\`.\`supply\` has precision 2000, and postgres takes 1 to 1000.\n  - \`Token\`.\`price\` has precision 0, and postgres takes 1 to 1000.\n  - \`Token\`.\`rate\` has scale 1001, and postgres takes 0 to 1000.\n\nFixes:\n  - Set the precision from 1 to 1000 and the scale from 0 to 1000, or\n  - Store the entity in clickhouse only, with @storage(clickhouse: true), which keeps a larger value as a String.",
    ),
    (
      "rejects a reference whose column takes an id postgres can't hold",
      `
type Holder @storage(postgres: true) {
  id: ID!
  token: Token!
}

type Token @storage(clickhouse: {orderBy: ["name"]}) {
  id: BigInt! @config(precision: 2000)
  name: String!
}
`,
      `
name: postgres-reference-precision
storage:
  postgres:
    default: true
  clickhouse:
    default: true
chains:
  - id: 1
    start_block: 0
`,
      "Schema validation failed:\n\nNumeric fields postgres can't hold:\n  - \`Holder\`.\`token\` has precision 2000, and postgres takes 1 to 1000.\n\nFixes:\n  - Set the precision from 1 to 1000 and the scale from 0 to 1000, or\n  - Store the entity in clickhouse only, with @storage(clickhouse: true), which keeps a larger value as a String.",
    ),
  ]->Array.forEach(((name, schema, yaml, message)) => {
    it(name, t => expectParseError(t, ~schema, yaml, message))
  })
})

describe("virtual ABI and IDL errors", () => {
  let evmYaml = `
name: abi-errors
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Token
        abi_file_path: abis/Token.json
        events:
          - event: Transfer
`

  it("reports an ABI path omitted from virtual files", t => {
    expectParseError(
      t,
      evmYaml,
      "Failed parsing abi types for events in contract Token on network 1: Failed to get ABI relative to the config: Virtual config file \"abis/Token.json\" was not provided",
    )
  })

  it("reports malformed ABI JSON", t => {
    expectParseError(
      t,
      ~files=dict{"abis/Token.json": "not json"},
      evmYaml,
      "Failed parsing abi types for events in contract Token on network 1: abis/Token.json is not valid JSON: expected ident at line 1 column 2.",
    )
  })

  it("reports events missing from an ABI", t => {
    expectParseError(
      t,
      ~files=dict{
        "abis/Token.json": `[{"type":"event","name":"Approval","inputs":[],"anonymous":false}]`,
      },
      evmYaml,
      "Failed parsing abi types for events in contract Token on network 1: Event Transfer not found in ABI file",
    )
  })

  it("reports an SVM IDL path omitted from virtual files", t => {
    expectParseError(
      t,
      `
name: missing-idl
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    idl: idls/program.json
    instructions: []
`,
      "Program 'Program': reading IDL at 'idls/program.json': Virtual config file \"idls/program.json\" was not provided",
    )
  })

  // `accounts` names the slots the raw `accountArguments` array already
  // carries, and `args` attaches a decoder. Neither implies the other, and an
  // empty list means the same as an absent one, so a row asks for whichever it
  // wants.
  it("takes SVM inline accounts and args independently", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~configYaml=`
name: independent-svm-layout
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions:
      - {name: namesOnly, discriminator: "0x01", accounts: [source]}
      - {name: argsOnly, discriminator: "0x02", args: [{name: amount, type: u64}]}
      - {name: neither, discriminator: "0x03"}
      - {name: emptyArgs, discriminator: "0x04", args: []}
`,
    )
    t.expect(
      firstContract(config).events->Array.map(
        event => {
          let svm = event->(Utils.magic: Internal.eventConfig => Internal.svmInstructionEventConfig)
          (svm.name, svm.accounts, svm.args)
        },
      ),
    ).toEqual([
      ("namesOnly", [Internal.Required("source")], JSON.Null),
      ("argsOnly", [], JSON.parseOrThrow(`[{"name":"amount","type":"u64"}]`)),
      ("neither", [], JSON.Null),
      ("emptyArgs", [], JSON.parseOrThrow("[]")),
    ])
  })
})

describe("SVM IDL catalog", () => {
  let poolIdl = `{
    "instructions": [
      {
        "name": "swap",
        "discriminator": [1],
        "accounts": [{"name": "payer"}, {"name": "pool"}],
        "args": [{"name": "amount", "type": "u64"}]
      },
      {
        "name": "deposit",
        "discriminator": [2],
        "accounts": [{"name": "vault"}],
        "args": []
      }
    ]
  }`
  let files = dict{"idls/program.json": poolIdl}
  let yaml = instructions =>
    `
name: svm-idl-catalog
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: Program
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    idl: idls/program.json
${instructions}`

  // Account slots read back as the YAML tokens that declare them, so an
  // expectation shows optionality and unnamed positions.
  let slotTokens = (slots: array<Internal.svmAccountSlot>) =>
    slots->Array.map(slot =>
      switch slot {
      | Unnamed => "_"
      | Required(name) => name
      | Optional(name) => "?" ++ name
      }
    )

  let catalog = (config: Config.t) =>
    firstContract(config).events->Array.map(event => {
      let svm = event->(Utils.magic: Internal.eventConfig => Internal.svmInstructionEventConfig)
      (svm.name, svm.discriminator, svm.accounts->slotTokens, svm.args)
    })

  // An IDL is a file the program's authors wrote, and nothing holds its names
  // to the identifier rule config.yaml names are held to. They reach the
  // generated types as string literals, where an unescaped quote would end the
  // literal early and leave the rest of the file as syntax.
  it("escapes an IDL instruction name that carries a quote", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~files=dict{
        "idls/program.json": `{
            "instructions": [{
              "name": "say\\"hi",
              "discriminator": [7],
              "accounts": [{"name": "payer"}],
              "args": [{"name": "amount", "type": "u64"}]
            }]
          }`,
      },
      ~configYaml=yaml("    instructions: []\n"),
      ~handlers=`
import { indexer } from "envio";
indexer.onInstruction(
  { program: "Program", instruction: "say\\"hi", fields: { instruction: ["args", "accounts"] } },
  async ({ instruction }) => {
    instruction.args.amount satisfies bigint;
    instruction.accounts.payer.toString();
  },
);
`,
    )
    t.expect(catalog(config)).toEqual([
      (`say\"hi`, Some("0x07"), ["payer"], JSON.parseOrThrow(`[{"name":"amount","type":"u64"}]`)),
    ])
  })

  it("rejects an overwrite that leaves out the whole layout", t => {
    expectParseError(
      t,
      ~files,
      yaml(`    instructions:
      - name: swap
        discriminator: "0x"
`),
      "Program 'Program', instruction 'swap': the IDL declares this instruction too, so this row replaces it rather than adding to the catalog. Spell out 'accounts' and 'args': an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.",
    )
  })

  // The IDL declares this name, so the row is an overwrite even though the
  // catalog has no entry for it. Read as an addition, it would take the empty
  // prefix and index every call the program receives, and the warning naming
  // the reason is suppressed for exactly the names a row mentions.
  it("rejects an overwrite of an instruction the IDL could not use", t => {
    expectParseError(
      t,
      ~files=dict{
        "idls/program.json": `{
            "instructions": [{
              "name": "swap",
              "discriminator": [1],
              "accounts": [],
              "args": [{"name": "amount", "type": {"coption": "u64"}}]
            }]
          }`,
      },
      yaml(`    instructions:
      - name: swap
        discriminator: "0x"
`),
      "Program 'Program', instruction 'swap': the IDL declares this instruction too, but it cannot be indexed as declared: idls/program.json:2:30: args.amount: `coption` is not Borsh-compatible and cannot be decoded. Spell out 'accounts' and 'args': an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.",
    )
  })

  // Absence used to mean "every instruction of the program", so a misspelled
  // name next to an IDL silently became a firehose instead of an error.
  it("requires a discriminator on every instruction row", t => {
    expectParseError(
      t,
      ~files,
      yaml(`    instructions:
      - name: anyCall
`),
      "Failed to deserialize config. Visit the docs for more information https://docs.envio.dev/docs/configuration-file: programs[0].instructions[0]: missing field `discriminator` at line 12 column 9",
    )
  })

  // Nothing in the catalog carries this name, so the row adds an instruction
  // and is read like any inline one: the empty prefix matches every call the
  // program receives.
  it("adds a program-wide instruction next to an IDL", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~configYaml=yaml(`    instructions:
      - name: anyCall
        discriminator: "0x"
`),
    )
    t.expect(catalog(config)).toEqual([
      ("deposit", Some("0x02"), ["vault"], JSON.parseOrThrow("[]")),
      (
        "swap",
        Some("0x01"),
        ["payer", "pool"],
        JSON.parseOrThrow(`[{"name":"amount","type":"u64"}]`),
      ),
      ("anyCall", None, [], JSON.Null),
    ])
  })

  it("keeps the full IDL catalog when YAML overwrites one instruction and adds another", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~schema=ApiTypesFixtures.schema,
      ~configYaml=yaml(`    instructions:
      - name: swap
        discriminator: "0x09"
        accounts: [source, dest]
        args:
          - { name: amountIn, type: u64 }
      - name: extra
        discriminator: "0xab"
        accounts: [payer]
        args:
          - { name: tag, type: u8 }
`),
      ~handlers=`
import { indexer } from "envio";
indexer.onInstruction({ program: "Program", instruction: "deposit" }, async () => {});
indexer.onInstruction({ program: "Program", instruction: "swap" }, async () => {});
indexer.onInstruction({ program: "Program", instruction: "extra" }, async () => {});
`,
    )
    t.expect(catalog(config)).toEqual([
      ("deposit", Some("0x02"), ["vault"], JSON.parseOrThrow("[]")),
      (
        "swap",
        Some("0x09"),
        ["source", "dest"],
        JSON.parseOrThrow(`[{"name":"amountIn","type":"u64"}]`),
      ),
      ("extra", Some("0xab"), ["payer"], JSON.parseOrThrow(`[{"name":"tag","type":"u8"}]`)),
    ])
  })

  it("overwrites an IDL instruction from YAML without merging accounts or args", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~configYaml=yaml(`    instructions:
      - name: swap
        discriminator: "0x09"
        accounts: [source]
        args: []
`),
    )
    t.expect(catalog(config)).toEqual([
      ("deposit", Some("0x02"), ["vault"], JSON.parseOrThrow("[]")),
      ("swap", Some("0x09"), ["source"], JSON.parseOrThrow("[]")),
    ])
  })

  // An overwrite says what a row on any other name says: the empty prefix
  // matches every instruction of the program, here in place of the prefix the
  // IDL declared for the name.
  it("makes an overwrite on the empty prefix program-wide", t => {
    let {config} = InternalTestIndexer.fromUserApi(
      ~files,
      ~configYaml=yaml(`    instructions:
      - name: swap
        discriminator: "0x"
        accounts: [source]
        args: []
`),
    )
    t.expect(catalog(config)).toEqual([
      ("deposit", Some("0x02"), ["vault"], JSON.parseOrThrow("[]")),
      ("swap", None, ["source"], JSON.parseOrThrow("[]")),
    ])
  })

  it("rejects a discriminator-only YAML row that shadows an IDL instruction", t => {
    expectParseError(
      t,
      ~files,
      yaml(`    instructions:
      - name: swap
        discriminator: "0x09"
`),
      "Program 'Program', instruction 'swap': the IDL declares this instruction too, so this row replaces it rather than adding to the catalog. Spell out 'accounts' and 'args': an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.",
    )
  })

  it("names only the field an overwrite left out", t => {
    expectParseError(
      t,
      ~files,
      yaml(`    instructions:
      - name: swap
        discriminator: "0x09"
        accounts: [source]
`),
      "Program 'Program', instruction 'swap': the IDL declares this instruction too, so this row replaces it rather than adding to the catalog. Spell out 'args': an overwrite takes nothing from the IDL, so a field left out here is absent, not inherited.",
    )
  })
})
