type sourceSyncOptions = {
  initialBlockInterval?: int,
  backoffMultiplicative?: float,
  accelerationAdditive?: int,
  intervalCeiling?: int,
  backoffMillis?: int,
  queryTimeoutMillis?: int,
  fallbackStallTimeout?: int,
  pollingInterval?: int,
}

type contract = {
  name: string,
  abi: EvmTypes.Abi.t,
  addresses: array<Address.t>,
  events: array<Internal.eventConfig>,
  startBlock: option<int>,
}

// A source config.yaml names for a chain, which Rust makes.
type evmRpcConfig = {
  url: string,
  sourceFor: Source.sourceFor,
  // With environment overrides applied.
  syncConfig: sourceSyncOptions,
  ws?: string,
  headers?: dict<string>,
}

// Unboxed so the runtime value is exactly what Rust's `HostConfig` holds: a
// number, or the string "latest".
@unboxed
type startBlock =
  | Block(int)
  | @as("latest") Latest

type simulatedTransaction = {simulateIndex: int, blockNumber: int, transactionIndex: int}

// The sources a chain fetches from. Rust makes the ones config.yaml names, by
// HyperSync URL and RPCs.
type sourceConfig =
  | EvmSourceConfig({hypersync: option<string>, rpcs: array<evmRpcConfig>})
  | FuelSourceConfig({hypersync: string})
  | SvmSourceConfig({hypersync: string})
  // A `simulate` run: the items the test fed in, parsed against the chain's
  // registrations. The source itself is built with the chain's address store,
  // like every other source, so it can apply the same gates.
  | SimulateSourceConfig({
      items: array<Internal.item>,
      // The index in the `simulate` array each of `items` came from: an event
      // fans out to one item per registration, and a transaction or a block
      // given on its own makes none.
      itemSimulateIndexes: array<int>,
      // The block a block handler selecting fields reads at a number, if the
      // simulated chain has one there.
      getBlock: int => option<Internal.eventBlock>,
      endBlock: int,
      page?: BufferPage.t,
      // Where each simulated transaction sits, by its index in the `simulate`
      // array: it enters as a raw row in `page`, so only the item a build
      // makes of it shows a handler ran.
      transactions: array<simulatedTransaction>,
    })
  // For tests: pass custom sources directly
  | CustomSources(array<Source.t>)

type chain = {
  name: string,
  id: ChainId.t,
  ecosystem: Ecosystem.name,
  // What config.yaml says, never rewritten. Once `Latest` is resolved against
  // the chain's head the block lives in the database
  // (`envio_chains.start_block`), and that is what every consumer past startup
  // reads.
  startBlock: startBlock,
  endBlock?: int,
  contracts: array<contract>,
  sourceConfig: sourceConfig,
}

// How a backend spells column names, mirroring `column_name_format` in
// config.yaml. Only the internal columns the runtime appends need it: user
// field names arrive resolved from Rust.
type columnNameFormat = | @as("original") Original | @as("snake_case") SnakeCase

type storage = {
  postgres: bool,
  clickhouse: bool,
  postgresColumnNameFormat: columnNameFormat,
  clickhouseColumnNameFormat: columnNameFormat,
}

let chainIdFieldName = "chainId"

let chainIdColumnName = format =>
  switch format {
  | Original => chainIdFieldName
  | SnakeCase => "chain_id"
  }

type contractHandler = {
  name: string,
  handler: option<string>,
}

type t = {
  name: string,
  description: option<string>,
  handlers: string,
  contractHandlers: array<contractHandler>,
  shouldRollbackOnReorg: bool,
  shouldSaveFullHistory: bool,
  // False when `disable_default_cross_chain: true` in config.yaml. Entities
  // carry their own resolved `crossChain`; this only decides the default for
  // effects that don't state one.
  defaultCrossChain: bool,
  storage: storage,
  // Widest scalar the internal chain-id columns need, resolved by the CLI from
  // the maximum active chain id. Older configs predate the field, and every id
  // they can express fits an INTEGER.
  chainIdMode: ChainId.mode,
  chainMap: ChainMap.t<chain>,
  // Derived from every chain's contracts, so an id means the same contract on
  // every chain and on every restart.
  contractMapping: ContractMapping.t,
  defaultChain: option<chain>,
  ecosystem: Ecosystem.t,
  enableRawEvents: bool,
  maxAddrInPartition: int,
  // Per-contract registered-address count past which a dynamic contract switches
  // to client-side filtering. Overridable in tests.
  clientFilterAddressThreshold: int,
  batchSize: int,
  // Slack (in blocks) below the lagged head within which a chain still counts as
  // ready to enter the reorg threshold, absorbing head advances between catch-up
  // and the entry check. Overridable in tests.
  reorgThresholdReadyTolerance: int,
  lowercaseAddresses: bool,
  isDev: bool,
  // An `envio start --chain` process: drives a subset of the schema's chains
  // while sibling processes drive the rest, so it only touches what its own
  // chains own: their partitions' indexes, their `ready_at`, their resume.
  isolated: bool,
  userEntitiesByName: dict<Internal.entityConfig>,
  userEntities: array<Internal.entityConfig>,
  allEnums: array<Table.enumConfig<Table.enum>>,
  // Whether checkpoint ids come from one counter or one per chain. Decided by
  // the schema alone: a cross-chain entity has rows any chain's reorg can
  // reach, so its checkpoints have to be comparable across chains.
  checkpointSequence: CheckpointSequence.t,
  // The config as Rust decoded it, which makes the indexer.
  native: Core.projectConfig,
  // Nothing below reads the environment itself.
  env: IndexerEnv.t,
}

// For the paths that have no chain to read a head from - the test indexer and
// simulated items - where `Latest` never gets resolved and every simulated
// block should be in range.
let startBlockOrZero = (chain: chain) =>
  switch chain.startBlock {
  | Block(startBlock) => startBlock
  | Latest => 0
  }

// --- Rust's `HostConfig` (`cli/src/indexer/config.rs`). ---

type svmAccountSlotItem = {name?: string, optional?: bool}

let svmAccountSlotFromItem = (slot: svmAccountSlotItem): Internal.svmAccountSlot =>
  switch (slot.name, slot.optional) {
  | (None, _) => Unnamed
  | (Some(name), Some(true)) => Optional(name)
  | (Some(name), _) => Required(name)
  }

type hostSvmEvent = {
  discriminator?: string,
  accounts?: array<svmAccountSlotItem>,
  args?: JSON.t,
}

type hostEvent = {
  name: string,
  // Absent for an anonymous EVM event.
  sighash?: string,
  params: array<Internal.paramMeta>,
  kind?: string,
  // EVM: what the event selects, the always-selected number, timestamp and
  // hash first.
  blockFields: array<Internal.evmBlockField>,
  transactionFields: array<Internal.evmTransactionField>,
  svm?: hostSvmEvent,
}

type hostContract = {
  name: string,
  abi: EvmTypes.Abi.t,
  handler?: string,
  events: array<hostEvent>,
  svmDefinedTypes?: JSON.t,
}

type hostSources = {hyperSync?: string, rpcs: array<evmRpcConfig>}

type hostChainContract = {name: string, addresses: array<string>, startBlock?: int}

type hostChain = {
  id: ChainId.t,
  name: string,
  startBlock: startBlock,
  endBlock?: int,
  contracts: array<hostChainContract>,
  sources: hostSources,
}

type compositeIndexFieldJson = {fieldName: string, direction: string}

type propertyJson = {
  name: string,
  postgresDbName?: string,
  clickhouseDbName?: string,
  @as("type") type_: string,
  isNullable?: bool,
  isArray?: bool,
  isIndex?: bool,
  linkedEntity?: string,
  @as("enum") enum_?: string,
  precision?: int,
  scale?: int,
}

type derivedFieldJson = {fieldName: string, derivedFromEntity: string, derivedFromField: string}

// The entity's `clickhouse` storage arg mirrors the @storage directive: either
// a boolean or a table options object, which implies enabled.
type entityStorageJson = {postgres?: bool, clickhouse?: unknown}

type entityJson = {
  name: string,
  crossChain?: bool,
  storage?: entityStorageJson,
  internal?: bool,
  properties: array<propertyJson>,
  derivedFields?: array<derivedFieldJson>,
  compositeIndices?: array<array<compositeIndexFieldJson>>,
}

type hostStorage = {
  postgres: bool,
  clickhouse: bool,
  postgresColumnNameFormat: columnNameFormat,
  clickhouseColumnNameFormat: columnNameFormat,
}

type hostConfig = {
  name: string,
  description?: string,
  handlers: string,
  ecosystem: Ecosystem.name,
  isDev: bool,
  isolated: bool,
  shouldRollbackOnReorg: bool,
  shouldSaveFullHistory: bool,
  enableRawEvents: bool,
  defaultCrossChain: bool,
  batchSize: int,
  chainIdMode: ChainId.mode,
  lowercaseAddresses: bool,
  storage: hostStorage,
  contracts: array<hostContract>,
  // In id order, from every configured chain.
  contractNames: array<string>,
  // The chains this process drives, in config order.
  chains: array<hostChain>,
  enums: dict<array<string>>,
  entities: array<entityJson>,
}

@send external hostOf: Core.projectConfig => hostConfig = "host"

let getFieldTypeAndSchema = (
  prop: propertyJson,
  ~enumConfigsByName: dict<Table.enumConfig<Table.enum>>,
) => {
  let typ = prop.type_
  let isNullable = prop.isNullable->Option.getOr(false)
  let isArray = prop.isArray->Option.getOr(false)
  let isIndex = prop.isIndex->Option.getOr(false)

  let (fieldType, baseSchema) = switch typ {
  | "string" => (Table.String, S.string->S.toUnknown)
  | "bytes" => (Table.Bytea, Utils.Schema.bytes->S.toUnknown)
  | "boolean" => (Table.Boolean, S.bool->S.toUnknown)
  | "int" => (Table.Int32, S.int->S.toUnknown)
  | "bigint" => (Table.BigInt({precision: ?prop.precision}), Utils.BigInt.schema->S.toUnknown)
  | "bigdecimal" => (
      Table.BigDecimal({
        config: ?(prop.precision->Option.map(p => (p, prop.scale->Option.getOr(0)))),
      }),
      BigDecimal.schema->S.toUnknown,
    )
  | "float" => (Table.Number, S.float->S.toUnknown)
  | "serial" => (Table.Serial, S.int->S.toUnknown)
  | "json" => (Table.Json, S.json(~validate=false)->S.toUnknown)
  | "date" => (Table.Date, Utils.Schema.dbDate->S.toUnknown)
  | "enum" => {
      let enumName = prop.enum_->Option.getOrThrow
      let enumConfig = enumConfigsByName->Dict.get(enumName)->Option.getOrThrow
      (Table.Enum({config: enumConfig}), enumConfig.schema->S.toUnknown)
    }
  | other => JsError.throwWithMessage("Unknown field type in entity config: " ++ other)
  }

  let fieldSchema = switch (fieldType, isArray) {
  | (Table.Bytea, true) => Utils.Schema.bytesArray->S.toUnknown
  | (_, true) => S.array(baseSchema)->S.toUnknown
  | (_, false) => baseSchema
  }
  let fieldSchema = if isNullable {
    Utils.Schema.nullTolerant(fieldSchema)->S.toUnknown
  } else {
    fieldSchema
  }

  (fieldType, fieldSchema, isNullable, isArray, isIndex)
}

let parseEnumsFromJson = (enumsJson: dict<array<string>>): array<Table.enumConfig<Table.enum>> => {
  enumsJson
  ->Dict.toArray
  ->Array.map(((name, variants)) =>
    Table.makeEnumConfig(~name, ~variants)->Table.fromGenericEnumConfig
  )
}

// The chain-id column appended to a per-chain entity's table. It completes the
// primary key so the same id can exist independently on every chain, and it's
// spelled per backend because the two can be configured with different
// `column_name_format`s.
let makeChainIdField = (~globalStorage: storage) =>
  Table.mkField(
    chainIdFieldName,
    ChainId,
    ~fieldSchema=ChainId.schema,
    ~isPrimaryKey=true,
    ~isChainId=true,
    ~postgresDbName=globalStorage.postgresColumnNameFormat->chainIdColumnName,
    ~clickhouseDbName=globalStorage.clickhouseColumnNameFormat->chainIdColumnName,
  )

let parseEntitiesFromJson = (
  entitiesJson: array<entityJson>,
  ~enumConfigsByName: dict<Table.enumConfig<Table.enum>>,
  ~globalStorage: storage,
  ~defaultCrossChain: bool,
): array<Internal.entityConfig> => {
  entitiesJson->Array.mapWithIndex((entityJson, index) => {
    let entityName = entityJson.name
    let crossChain = entityJson.crossChain->Option.getOr(defaultCrossChain)

    let fields: array<Table.fieldOrDerived> = entityJson.properties->Array.map(prop => {
      let (fieldType, fieldSchema, isNullable, isArray, isIndex) = getFieldTypeAndSchema(
        prop,
        ~enumConfigsByName,
      )
      Table.mkField(
        prop.name,
        fieldType,
        ~fieldSchema,
        ~isPrimaryKey=prop.name === "id",
        ~isNullable,
        ~isArray,
        ~isIndex,
        ~linkedEntity=?prop.linkedEntity,
        ~postgresDbName=?prop.postgresDbName,
        ~clickhouseDbName=?prop.clickhouseDbName,
      )
    })

    let derivedFields: array<Table.fieldOrDerived> =
      entityJson.derivedFields
      ->Option.getOr([])
      ->Array.map(df =>
        Table.mkDerivedFromField(
          df.fieldName,
          ~derivedFromEntity=df.derivedFromEntity,
          ~derivedFromField=df.derivedFromField,
        )
      )

    let compositeIndexes =
      entityJson.compositeIndices
      ->Option.getOr([])
      ->Array.map(ci =>
        ci->Array.map(
          f => {
            Table.fieldName: f.fieldName,
            direction: f.direction == "Asc" ? Table.Asc : Table.Desc,
          },
        )
      )

    let table = Table.mkTable(
      entityName,
      ~fields=Array.concatMany(
        fields,
        [crossChain ? [] : [makeChainIdField(~globalStorage)], derivedFields],
      ),
      ~compositeIndexes,
    )

    let getApiFieldName = (prop: propertyJson) =>
      switch prop.linkedEntity {
      | Some(_) => prop.name ++ "_id"
      | None => prop.name
      }

    // Build schema dynamically from properties
    // Use API field names (with _id suffix for linked entities) as schema
    // locations to match the generated entity types
    let schema = S.schema(s => {
      let dict = Dict.make()
      entityJson.properties->Array.forEach(
        prop => {
          let (_, fieldSchema, _, _, _) = getFieldTypeAndSchema(prop, ~enumConfigsByName)
          dict->Dict.set(prop->getApiFieldName, s.matches(fieldSchema))
        },
      )
      dict
    })

    // Resolve per-entity storage against the global config. The CLI
    // validates that an entity never opts into a backend the global
    // config didn't enable, and that at least one backend stays true
    // for an annotated entity, so `getOr(false)` is safe here.
    let storage: Internal.entityStorage = switch entityJson.storage {
    | Some(s) =>
      let postgres = s.postgres->Option.getOr(false)
      switch s.clickhouse {
      | Some(clickhouse) if typeof(clickhouse) === #boolean => {
          postgres,
          clickhouse: clickhouse->(Utils.magic: unknown => bool),
        }
      | Some(options) => {
          postgres,
          clickhouse: true,
          clickhouseOptions: options->(Utils.magic: unknown => Internal.clickhouseTableOptions),
        }
      | None => {postgres, clickhouse: false}
      }
    | None => {
        postgres: globalStorage.postgres,
        clickhouse: globalStorage.clickhouse,
      }
    }

    {
      Internal.name: entityName,
      index,
      schema: schema->(Utils.magic: S.t<dict<unknown>> => S.t<Internal.entity>),
      table,
      storage,
      crossChain,
      internal: entityJson.internal->Option.getOr(false),
    }->Internal.fromGenericEntityConfig
  })
}

let getChain = (config, ~chainId) =>
  config.chainMap->ChainMap.has(chainId)
    ? chainId
    : JsError.throwWithMessage(
        "No chain with id " ++ chainId->ChainId.toString ++ " found in config.yaml",
      )

// Whether every entity belongs to exactly one chain. Read off the checkpoint
// sequence rather than the entities again: a chain gets a counter of its own
// only when no other chain can reach its rows, which is the same fact and the
// one that makes splitting a run across processes safe.
let isPerChain = (config: t) =>
  switch config.checkpointSequence {
  | PerChain => true
  | SharedAcrossChains => false
  }

// The events a contract's chains index, as `HandlerRegister` resolves its
// registrations against them.
let buildContractEvents = (
  contract: hostContract,
  ~ecosystemName: Ecosystem.name,
  ~addresses: array<string>,
) =>
  contract.events->Array.map((event): Internal.eventConfig => {
    let contractName = contract.name
    let eventName = event.name
    switch ecosystemName {
    | Fuel =>
      (EventConfigBuilder.buildFuelEventConfig(
        ~contractName,
        ~eventName,
        ~kind=event.kind->Option.getOrThrow,
        ~sighash=event.sighash->Option.getOrThrow,
        ~rawAbi=contract.abi->(Utils.magic: EvmTypes.Abi.t => JSON.t),
      ) :> Internal.eventConfig)
    | Svm =>
      // Rust places a program on a chain by its one program_id.
      let svm = event.svm->Option.getOrThrow
      (EventConfigBuilder.buildSvmInstructionEventConfig(
        ~contractName,
        ~instructionName=eventName,
        ~programId=addresses->Array.getUnsafe(0)->SvmTypes.Pubkey.fromStringUnsafe,
        ~discriminator=svm.discriminator,
        ~accounts=svm.accounts->Option.getOr([])->Array.map(svmAccountSlotFromItem),
        ~args=svm.args->Option.getOr(JSON.Null),
        ~definedTypes=contract.svmDefinedTypes->Option.getOr(JSON.Null),
      ) :> Internal.eventConfig)
    | Evm =>
      (EventConfigBuilder.buildEvmEventConfig(
        ~contractName,
        ~eventName,
        ~sighash=event.sighash,
        ~params=event.params,
        ~blockFields=event.blockFields,
        ~transactionFields=event.transactionFields,
      ) :> Internal.eventConfig)
    }
  })

// The config Rust decoded, as JavaScript reads it.
let fromNative = (native: Core.projectConfig) => {
  let env = IndexerEnv.ofConfig(native)
  let host = native->hostOf
  let ecosystemName = host.ecosystem
  let ecosystem = switch ecosystemName {
  | Evm => Evm.make()
  | Fuel => Fuel.make()
  | Svm => Svm.make()
  }

  let chains = host.chains->Array.map(hostChain => {
    let chainId = hostChain.id
    let contracts = hostChain.contracts->Array.map(chainContract => {
      let contract =
        host.contracts
        ->Array.find(contract => contract.name === chainContract.name)
        ->Option.getOrThrow
      {
        name: contract.name,
        abi: contract.abi,
        addresses: chainContract.addresses->Array.map(Address.unsafeFromString),
        events: contract->buildContractEvents(~ecosystemName, ~addresses=chainContract.addresses),
        startBlock: chainContract.startBlock,
      }
    })
    let {sources} = hostChain
    {
      name: hostChain.name,
      id: chainId,
      ecosystem: ecosystemName,
      startBlock: hostChain.startBlock,
      endBlock: ?hostChain.endBlock,
      contracts,
      sourceConfig: switch ecosystemName {
      | Evm => EvmSourceConfig({hypersync: sources.hyperSync, rpcs: sources.rpcs})
      | Fuel => FuelSourceConfig({hypersync: sources.hyperSync->Option.getOrThrow})
      | Svm => SvmSourceConfig({hypersync: sources.hyperSync->Option.getOrThrow})
      },
    }
  })

  let allEnums = host.enums->parseEnumsFromJson
  let enumConfigsByName =
    allEnums->Array.map(enumConfig => (enumConfig.name, enumConfig))->Dict.fromArray
  let globalStorage: storage = {
    postgres: host.storage.postgres,
    clickhouse: host.storage.clickhouse,
    postgresColumnNameFormat: host.storage.postgresColumnNameFormat,
    clickhouseColumnNameFormat: host.storage.clickhouseColumnNameFormat,
  }
  let userEntities =
    host.entities->parseEntitiesFromJson(
      ~enumConfigsByName,
      ~globalStorage,
      ~defaultCrossChain=host.defaultCrossChain,
    )

  {
    name: host.name,
    description: host.description,
    handlers: host.handlers,
    contractHandlers: host.contracts->Array.map(({name, ?handler}) => {name, handler}),
    shouldRollbackOnReorg: host.shouldRollbackOnReorg,
    shouldSaveFullHistory: host.shouldSaveFullHistory,
    defaultCrossChain: host.defaultCrossChain,
    storage: globalStorage,
    chainIdMode: host.chainIdMode,
    chainMap: chains->Array.map(chain => (chain.id, chain))->ChainMap.fromArrayUnsafe,
    // Ids are what the migration that created the schema stored, so they come
    // from every configured chain, not only the ones this process drives.
    contractMapping: ContractMapping.make(~names=host.contractNames),
    defaultChain: chains->Array.get(0),
    enableRawEvents: host.enableRawEvents,
    ecosystem,
    maxAddrInPartition: env.maxPartitionSize,
    clientFilterAddressThreshold: env.clientFilterAddressThreshold,
    batchSize: host.batchSize,
    reorgThresholdReadyTolerance: 100,
    lowercaseAddresses: host.lowercaseAddresses,
    isDev: host.isDev,
    isolated: host.isolated,
    // Keyed by the capitalized entity name to match the handler-context
    // accessor (`context.Pool_snapshots`) the generated types expose, while
    // entityConfig.name stays the original schema name used for the physical
    // Postgres/ClickHouse tables.
    userEntitiesByName: userEntities
    ->Array.map(entityConfig => (entityConfig.name->Utils.String.capitalize, entityConfig))
    ->Dict.fromArray,
    userEntities,
    allEnums,
    checkpointSequence: CheckpointSequence.fromEntities(userEntities),
    native,
    env,
  }
}

let normalizeEvmAddress = (config: t, address: Address.t) =>
  Core.getAddon().normalizeEvmAddress(
    ~address=address->Address.toString,
    ~shouldChecksum=!config.lowercaseAddresses,
  )->Null.toOption

// Canonicalize a user-provided address to the configured casing so it matches
// addresses parsed from config.yaml during matching. HyperSync/RPC data arrives
// already canonical; only user-land input (simulate srcAddress, contractRegister
// add) can carry arbitrary casing and needs this before comparison.
let normalizeUserAddress = (config: t, address: Address.t): Address.t =>
  switch config.ecosystem.name {
  | Ecosystem.Evm =>
    switch config->normalizeEvmAddress(address) {
    | Some(normalized) => normalized
    | None =>
      JsError.throwWithMessage(
        `Address "${address->Address.toString}" is invalid. Expected a 20-byte hex string starting with 0x.`,
      )
    }
  // TODO: Ideally we should do the same for other ecosystems
  | Ecosystem.Fuel | Ecosystem.Svm => address
  }

// Relaxed counterpart to normalizeUserAddress, used only for simulate srcAddress.
// Tests commonly use short placeholder strings like "0xfoo" as a stand-in
// identity (e.g. for a wildcard event whose srcAddress doesn't need to resolve
// to any real contract), so only the "0x" prefix is enforced here. A real
// address is normalized whatever its input casing; a placeholder that isn't
// valid hex only follows the configured casing.
let normalizeSimulateAddress = (config: t, address: Address.t): Address.t =>
  switch config.ecosystem.name {
  | Ecosystem.Evm =>
    let str = address->Address.toString
    if !(str->String.startsWith("0x")) {
      JsError.throwWithMessage(
        `simulate: srcAddress "${str}" is invalid. Expected a string starting with "0x".`,
      )
    }
    switch config->normalizeEvmAddress(address) {
    | Some(normalized) => normalized
    | None if config.lowercaseAddresses => str->String.toLowerCase->Address.unsafeFromString
    | None => address
    }
  | Ecosystem.Fuel | Ecosystem.Svm => address
  }

// Where this process loads its config from: the CLI command says, and a
// worker or a test sets it before the first `load`. Setting it again
// invalidates the memo.
%%private(let source: ref<Core.loadConfigOptions> = ref(({}: Core.loadConfigOptions)))
%%private(let cached: ref<option<t>> = ref(None))

let setSource = (options: Core.loadConfigOptions): unit => {
  source := options
  cached := None
}

// Parsed once per process: what the command, or a worker's supervisor,
// decided is part of what `setSource` gave.
let load = () =>
  switch cached.contents {
  | Some(c) => c
  | None => {
      let c = Core.loadProjectConfig(source.contents)->fromNative
      cached := Some(c)
      c
    }
  }

// What only tests call.
module Testing = {
  // A config parsed the way a user's project would, from `yaml` and what the
  // options give, never the filesystem. `env` feeds the YAML's interpolation;
  // runtime settings still come from the process environment.
  let fromUserApi = (~schema=?, ~env=?, ~files=?, ~command=?, yaml) =>
    Core.Testing.projectConfigFromUserApi(yaml, {?schema, ?env, ?files, ?command})->fromNative

  // The same config driving only `chainIds`: Rust loads it again under
  // `envio start --chain`'s command, and the chains already built stay, so
  // what a test set on them stays too.
  let isolate = (config: t, ~chainIds: array<ChainId.t>) => {
    chainIds->Array.forEach(chainId => config->getChain(~chainId)->ignore)
    let native = config.native->Core.Testing.projectConfigWithCommand({
      isolatedChains: chainIds,
      isDev: config.isDev,
    })
    let chains =
      config.chainMap->ChainMap.values->Array.filter(chain => chainIds->Array.includes(chain.id))
    {
      ...config,
      native,
      chainMap: chains->Array.map(chain => (chain.id, chain))->ChainMap.fromArrayUnsafe,
      defaultChain: chains->Array.get(0),
      isolated: true,
    }
  }

  // Makes `load` return `config`: what a test indexer runs.
  let prime = (config: t): unit => cached := Some(config)
}
