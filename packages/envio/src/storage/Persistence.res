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

// One flush group: the changes an entity accumulated within a single chain
// scope. A per-chain entity contributes one group per chain, and the scope is
// what stamps the chain id onto the rows. It's never re-derived downstream.
type updatedEntity = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  changes: array<Change.t<Internal.entity>>,
  shouldSaveHistory: bool,
}

// What Rust asks a write to stage.
type stageWrite = {
  checkpoints: Runtime.writeCheckpoints,
  diffCheckpoints: array<Runtime.diffCheckpoint>,
  registeredAddresses: option<AddressRows.registered>,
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
  getRollbackData: (
    ~entityConfig: Internal.entityConfig,
    // The checkpoint each rolled back chain keeps rows up to.
    ~bounds: array<Runtime.chainCheckpoint>,
  ) => promise<(array<rollbackRemoval>, array<Internal.entity>)>,
  // Stages what the next write takes into arenas the write reads: the
  // entity changes, the batches' raw events and the effect cache outputs. An
  // indexer with no stores (the test indexer's) writes them itself instead,
  // and answers with nothing staged.
  stageWrite: (
    ~write: stageWrite,
    ~config: Config.t,
    ~updatedEffectsCache: array<updatedEffectCache>,
    ~updatedEntities: array<updatedEntity>,
    // The items of the batches the write takes, for their raw events.
    ~items: array<Internal.item>,
  ) => Runtime.answer,
  // Release any long-lived resources (e.g. the postgres connection pool) so
  // short-lived CLI commands like `db-migrate setup` can exit cleanly.
  close: unit => promise<unit>,
}

exception StorageError({message: string, reason: exn})

// The database connection went before a load got through. Raised only where
// sending it again as it was is safe.
exception ConnectionLost(string)
