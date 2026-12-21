// The type reflects an cache table in the db
// It might be present even if the effect is not used in the application.
// The stored caches are keyed by `tableName` (the full cache address), so a
// cross-chain and a chain-scoped cache for the same effect are tracked
// independently.
type effectCacheRecord = {
  effectName: string,
  scope: Internal.chainScope,
  tableName: string,
  // Number of rows in the table
  mutable count: int,
}

// Carries the already-resolved cache address (`table`) rather than an effect +
// scope: the scope is contextual (resolved per call from the handler's chain),
// so the write layer only needs the concrete table it targets.
type updatedEffectCache = {
  table: Table.table,
  itemSchema: S.t<Internal.effectCacheItem>,
  items: array<Internal.effectCacheItem>,
  shouldInitialize: bool,
}

// A call of an effect with mode "durableDeliveryAfterCommit", saved with the
// block that made it and sent once that block commits. Its key orders a
// chain's deliveries the way they were called.
type delivery = {
  chainId: ChainId.t,
  checkpointId: Internal.checkpointId,
  index: int,
  effectId: int,
  // Called from onRollback, so sent before any later delivery of its chain.
  isRollbackBoundary: bool,
  // JSON text.
  input: string,
}

// One flush group: the changes an entity accumulated within a single chain
// scope. A per-chain entity contributes one group per chain, and the scope is
// what stamps the chain id onto the rows. It's never re-derived downstream.
type updatedEntity = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  changes: array<Change.t<Internal.entity>>,
}

// An id the rollback must delete, together with the scope its row lives in.
type rollbackRemoval = {
  entityId: EntityId.t,
  scope: Internal.chainScope,
}

type storage = {
  // Identifier used as the `storage` label on Prometheus metrics.
  name: string,
  // The `storage` label for an entity's loads: one Postgres doesn't keep is
  // served by ClickHouse.
  entityStoreName: Internal.entityConfig => string,
  // Returns rows matching the filter.
  // Field values are serialized and rows parsed with the table's field schemas.
  // `ConnectionLost` when the connection went, which a load can simply run
  // again.
  @raises("StorageError")
  loadOrThrow: (~filter: EntityFilter.t, ~table: Table.table) => promise<array<unknown>>,
  // Creates whatever indexes the filters need and aren't there yet, resolving
  // once they're queryable. Best-effort: it resolves even when a build fails,
  // leaving the query to run unindexed rather than failing the handler.
  ensureQueryIndexes: (
    ~entityConfig: Internal.entityConfig,
    ~scope: Internal.chainScope,
    ~filters: array<EntityFilter.t>,
  ) => promise<unit>,
  // This is to download cache from the database to .envio/cache
  dumpEffectCache: unit => promise<unit>,
  reset: unit => promise<unit>,
  // Rollback data for an entity, as decoded entities rather than storage rows:
  // only the storage knows how it encoded them, so each one decodes its own
  // before handing them back.
  // Everything above `bounds` on each chain they name.
  getRollbackData: (
    ~entityConfig: Internal.entityConfig,
    ~bounds: StorageClient.frontier,
  ) => promise<(array<rollbackRemoval>, array<Internal.entity>)>,
  // Registers the effects this run creates, as name and mode, and returns the
  // id of each, in the order given. Writes only what no run registered yet.
  registerEffects: (~effects: array<StorageClient.effectRegistration>) => promise<array<int>>,
  // Up to `limit` of an effect's pending deliveries on a chain, in call order,
  // after `after` (checkpoint id, index) when given.
  readPendingDeliveries: (
    ~effectId: int,
    ~chainId: ChainId.t,
    ~after: option<(Internal.checkpointId, int)>,
    ~limit: int,
  ) => promise<array<StorageClient.storedDelivery>>,
  // How many of an effect's pending deliveries on a chain storage holds in
  // call order after `after` when given, up to checkpoint `upTo`.
  countPendingDeliveries: (
    ~effectId: int,
    ~chainId: ChainId.t,
    ~after: option<(Internal.checkpointId, int)>,
    ~upTo: Internal.checkpointId,
  ) => promise<int>,
  // In one transaction.
  recordDeliveryOutcomes: (
    ~succeeded: array<StorageClient.deliveryOutcome>,
    ~failed: array<StorageClient.deliveryOutcome>,
    ~givenUp: array<StorageClient.deliveryOutcome>,
  ) => promise<unit>,
  // Release any long-lived resources (e.g. the postgres connection pool) so
  // short-lived CLI commands like `db-migrate setup` can exit cleanly.
  close: unit => promise<unit>,
}

exception StorageError({message: string, reason: exn})

// The database connection went before the operation got through. Raised only
// where sending the operation again as it was is safe: a read or an upsert.
exception ConnectionLost(string)
