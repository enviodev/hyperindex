open Vitest

let expectParseError = (t, yaml, message) => {
  let actual = try {
    InternalTestIndexer.fromUserApi(~configYaml=yaml)->ignore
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
})

describe("system config validation", () => {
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

  // `envio codegen` accepts this config: only a run, which serializes it, fails.
  it("rejects configs where every chain is skipped", t => {
    expectParseError(
      t,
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
    )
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

describe("SVM config", () => {
  let prefix = `
name: svm-validation
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
`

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
})

describe("SVM inline instructions", () => {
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
})
