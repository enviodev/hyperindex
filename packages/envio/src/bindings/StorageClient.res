// Rows cross in arenas both ways. A write stages its rows into memory the addon
// lends (`beginChanges`/`beginRows` to `commitStage`); a read lands its rows in
// a Rust-owned arena that `lendResult` hands over and `releaseResult` takes
// back. Reading or writing through a buffer after it has been handed back is
// what detaching prevents. The rules are the ones at the top of
// `packages/cli/src/columnar/mod.rs`. The calls are the indexer's: an indexer
// made without stores (the test indexer's) refuses them.

type t = Core.indexer

type postgresOptions = {
  host: string,
  port: int,
  user: string,
  password: string,
  database: string,
  // As `ENVIO_PG_SSL_MODE` spells it.
  ssl: string,
  maxConnections: int,
  applicationName: string,
  pgSchema: string,
  // Hasura cannot read a `numeric[]`, so a schema it tracks stores those as
  // `text[]` (issue #788). A schema the storage creates is tracked in it.
  // Absent or disabled, Hasura is left alone.
  hasura?: IndexerEnv.hasura,
  // An `envio start --chain` process: builds and looks for a per-chain
  // entity's indexes on its own chains' partitions only.
  isolated: bool,
}

type clickHouseOptions = {
  url: string,
  username: string,
  password: string,
  database: string,
  replicated: bool,
  databaseEngine?: string,
}

type options = {
  postgres: postgresOptions,
  clickhouse?: clickHouseOptions,
}

type queryResult = {
  handle: int,
  names: array<string>,
  kinds: array<Reading.kind>,
  // What a list column's elements are; null for a column that is not a list.
  elementKinds: array<Null.t<Reading.kind>>,
  rows: int,
}

type store = Postgres | ClickHouse

type stagedField = Staging.stagedField

type entityLayout = {
  name: string,
  // The store the entity is read from; none when no configured store keeps it.
  home?: store,
  fields: array<stagedField>,
}

// How every batch is laid out: an entity's change set is its fields, then each
// change's checkpoint and whether it deletes.
type layouts = {
  // By entity index.
  entities: array<entityLayout>,
  rawEvents: array<stagedField>,
  effectCache: array<stagedField>,
}

type stagedTable = RawEvents | EffectCache

type addresses = {
  chainIds: array<ChainId.t>,
  addresses: array<NodeJs.Buffer.t>,
  contractIds: array<int>,
  // Left out for a key.
  registrationBlocks?: array<int>,
}

type bounds = {
  chainIds: array<ChainId.t>,
  checkpointIds: array<bigint>,
}

// `chainId` is left out for a cross-chain cache.
type storedEffectCache = {
  effectName: string,
  chainId?: ChainId.t,
  tableName: string,
  rows: int,
}

type rollbackData = {removed: queryResult, restored: queryResult}

// An optional field is left out rather than null, both ways: the addon refuses
// a null for one, and leaves out one it has no value for.

// One entity's changes within one chain scope, staged.
type changes = {
  entity: int,
  chainId?: ChainId.t,
  keepsHistory: bool,
  changes: int,
}

type effectCacheWrite = {table: string, create: bool, rows: int}

@send
external openNative: (
  Core.indexerCtor,
  options,
  Null.t<Core.projectConfig>,
  Logger.native,
  array<string>,
) => t = "open"

// The indexer of the entities `config` declares, or of none, kept in the stores `options` names, made only for its
// storage. The addon logs through `logger` itself, with the fields bound to it.
let make = (options, ~config=?, ~logger: Logger.t) =>
  Core.getAddon().indexer->openNative(
    options,
    config->Null.fromOption,
    logger.output.native,
    logger.boundFieldsJson,
  )

@send external layouts: t => layouts = "layouts"

@send external beginChanges: (t, ~entity: int, ~rows: int) => Staging.begun = "beginChanges"

@send external beginRows: (t, ~table: stagedTable, ~rows: int) => Staging.begun = "beginRows"

@send
external growStage: (
  t,
  ~handle: int,
  ~column: int,
  ~needed: int,
  ~stale: ArrayBuffer.t,
) => ArrayBuffer.t = "growStage"

@send
external commitStage: (t, ~handle: int, ~buffers: array<ArrayBuffer.t>) => unit = "commitStage"

@send external abortStage: (t, ~handle: int, ~buffers: array<ArrayBuffer.t>) => unit = "abortStage"

@send external discardStaged: (t, array<int>) => unit = "discardStaged"

let arena = (client, begin): Staging.arena => {
  beginStage: (~rows) => begin(~rows),
  growStage: (~handle, ~column, ~needed, ~stale) =>
    client->growStage(~handle, ~column, ~needed, ~stale),
  commitStage: (~handle, ~buffers) => client->commitStage(~handle, ~buffers),
  abortStage: (~handle, ~buffers) => client->abortStage(~handle, ~buffers),
}

@send
external queryForTestsRaw: (t, string, array<Null.t<string>>) => promise<queryResult> =
  "queryForTests"

@send external lendResult: (t, int) => array<ArrayBuffer.t> = "lendResult"

@send external releaseResult: (t, int, array<ArrayBuffer.t>) => unit = "releaseResult"

// Reads a result out of the arena and hands the buffers back. Nothing outside
// this function keeps a view into them, which is what makes the memory safe to
// free.
let read = (client, {handle, names, kinds, elementKinds, rows}) => {
  let buffers = client->lendResult(handle)
  let result = try {
    Reading.rows(~buffers, ~names, ~kinds, ~elementKinds, ~rows)
  } catch {
  | exn =>
    client->releaseResult(handle, buffers)
    throw(exn)
  }
  client->releaseResult(handle, buffers)
  result
}

let queryForTests = async (client, sql, ~params=[]) =>
  client->read(await client->queryForTestsRaw(sql, params))

@send
external loadWhereRaw: (t, int, array<LoadCondition.t>) => promise<queryResult> = "loadWhere"

let loadWhere = async (client, ~entity, ~conditions) =>
  client->read(await client->loadWhereRaw(entity, conditions))

@send
external loadEffectCacheRaw: (t, string, array<LoadCondition.t>) => promise<queryResult> =
  "loadEffectCache"

let loadEffectCache = async (client, ~table, ~conditions) =>
  client->read(await client->loadEffectCacheRaw(table, conditions))

@send
external clickHouseRowsForTestsRaw: (t, int) => promise<queryResult> = "clickhouseRowsForTests"

let clickHouseRowsForTests = async (client, ~entity) =>
  client->read(await client->clickHouseRowsForTestsRaw(entity))

@send external historyForTestsRaw: (t, int) => promise<queryResult> = "historyForTests"

let historyForTests = async (client, ~entity) =>
  client->read(await client->historyForTestsRaw(entity))

// Null when the indexes are already there, which is every call but the first,
// and every call for an entity Postgres doesn't keep.
@send
external ensureQueryIndexes: (
  t,
  ~entity: int,
  ~chainId: Null.t<ChainId.t>,
  ~columns: array<string>,
) => Null.t<promise<unit>> = "ensureQueryIndexes"

@send external rollbackData: (t, int, bounds) => promise<rollbackData> = "rollbackData"

// Never rejects: a dump that doesn't finish is logged.
@send external dumpEffectCache: (t, string) => promise<unit> = "dumpEffectCache"

@send external reset: t => promise<unit> = "reset"

@send external close: t => promise<unit> = "close"
