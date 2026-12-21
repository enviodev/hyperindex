// Rows cross in arenas both ways. A write stages its rows into memory the addon
// lends (`beginChanges`/`beginRows` to `commitStage`); a read lands its rows in
// a Rust-owned arena that `lendResult` hands over and `releaseResult` takes
// back. Reading or writing through a buffer after it has been handed back is
// what detaching prevents. The rules are the ones at the top of
// `packages/cli/src/storage/columnar/mod.rs`. The calls are the indexer's: an
// indexer made without stores (the test indexer's) stages its writes the same
// way and refuses the reads.

type t = Core.indexer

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
  deliveries: array<stagedField>,
}

type stagedTable = RawEvents | EffectCache | Deliveries

// Every chain's checkpoint, as columns.
type frontier = {
  chainIds: array<ChainId.t>,
  checkpointIds: array<Internal.checkpointId>,
}

type addresses = {
  chainIds: array<ChainId.t>,
  addresses: array<NodeJs.Buffer.t>,
  contractIds: array<int>,
  registrationBlocks: array<int>,
}

// `chainId` is left out for a cross-chain cache.
type storedEffectCache = {
  effectName: string,
  chainId?: ChainId.t,
  tableName: string,
  rows: int,
}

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

// The rows of an entity within a chain scope that `conditions` name, as a
// handler reads them: what earlier batches wrote, whether storage holds it
// yet or not.
@send
external readEntitiesRaw: (
  t,
  int,
  Null.t<ChainId.t>,
  array<LoadCondition.t>,
) => promise<queryResult> = "readEntities"

let readEntities = async (client, ~entity, ~chainId, ~conditions) =>
  client->read(await client->readEntitiesRaw(entity, chainId, conditions))

// Rows a memory store holds already, staged as a change set: the test
// indexer's entities from before its run started.
@send
external seedEntities: (t, int, Null.t<ChainId.t>, int) => unit = "seedEntities"

type effectRegistration = {name: string, mode: Internal.storedEffectMode}

type storedEffect = {name: string, id: int}

type pendingDeliveries = {effectId: int, chainId: ChainId.t, count: int}

type storedDelivery = {
  chainId: ChainId.t,
  checkpointId: bigint,
  index: int,
  effectId: int,
  isRollbackBoundary: bool,
  // JSON text.
  input: string,
  attemptCount: int,
  // Unix milliseconds.
  firstAttemptedAt: Nullable.t<float>,
  lastAttemptedAt: Nullable.t<float>,
}

type resumedEffects = {
  // Every effect any run registered.
  effects: array<storedEffect>,
  // Pending deliveries a lane reads a window at a time: all but those called
  // from onRollback.
  pending: array<pendingDeliveries>,
  // The pending deliveries called from onRollback, in key order.
  rollbackBoundaries: array<storedDelivery>,
}

type deliveryOutcome = {
  chainId: ChainId.t,
  checkpointId: bigint,
  index: int,
  attemptCount: int,
  // Unix milliseconds.
  firstAttemptedAt: float,
  // Unix milliseconds.
  lastAttemptedAt: float,
  // Unix milliseconds: what a succeeded or given-up one records as finished.
  attemptEndedAt: float,
  error?: string,
}

// Registers the effects this run creates and returns the id of each, in the
// order given. Storage is written only for an effect no run registered, or
// one whose mode changed.
@send
external registerEffects: (t, array<effectRegistration>) => promise<array<int>> = "registerEffects"

type deliveryKey = {checkpointId: bigint, index: int}

// Up to `limit` of an effect's pending deliveries on a chain, in call order,
// after `after` when given.
@send
external readPendingDeliveries: (
  t,
  ~effectId: int,
  ~chainId: ChainId.t,
  ~after: Nullable.t<deliveryKey>,
  ~limit: int,
) => promise<array<storedDelivery>> = "readPendingDeliveries"

// How many of an effect's pending deliveries on a chain storage holds in call
// order after `after` when given, up to checkpoint `upTo`.
@send
external countPendingDeliveries: (
  t,
  ~effectId: int,
  ~chainId: ChainId.t,
  ~after: Nullable.t<deliveryKey>,
  ~upTo: bigint,
) => promise<int> = "countPendingDeliveries"

// In one transaction.
@send
external recordDeliveryOutcomes: (
  t,
  ~succeeded: array<deliveryOutcome>,
  ~failed: array<deliveryOutcome>,
  ~givenUp: array<deliveryOutcome>,
) => promise<unit> = "recordDeliveryOutcomes"

// Never rejects: a dump that doesn't finish is logged.
@send external dumpEffectCache: (t, string) => promise<unit> = "dumpEffectCache"

@send external reset: t => promise<unit> = "reset"

@send external close: t => promise<unit> = "close"
