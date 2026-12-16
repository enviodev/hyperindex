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

type rollback = {
  // Where the rollback left each chain it moved. The write gives each a diff
  // checkpoint at that block, ahead of the batch's own, in this order, and the
  // rows marked `RollbackDiff` take it.
  diffBlocks: array<Runtime.chainBlock>,
  // How far back the deletes reach on each chain, travelling with the diff so
  // the write leaves an untouched sibling's rows alone.
  floors: RollbackFloors.t,
  // The address registrations the rollback dropped, as the chains' address
  // stores resolved them. Deleted by primary key in the same transaction.
  rolledBackAddresses: array<AddressRows.key>,
  // Where the rollback left every chain it moved. Written with the diff rather
  // than waiting for a batch of those chains' own: the batch that carries the
  // diff can belong to a chain the rollback never touched, and a chain whose
  // stored progress outlived the checkpoints backing it would resume past
  // blocks it never re-indexed.
  progressedChains: array<InternalTable.Chains.progressedChain>,
  // Unix milliseconds: when the deliveries of the removed blocks, never to be
  // sent, are marked finished.
  cancelledAt: float,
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
  shouldSaveHistory: bool,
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
  // Creates every index the schema promises for the given chains, without
  // touching `ready_at`. For a resumed indexer that is already ready and so
  // never runs `finalizeBackfill`: an index dropped or invalidated while it was
  // down would otherwise never be rebuilt. Best-effort, and safe to run with
  // indexing live.
  ensureSchemaIndexes: (~chainIds: array<ChainId.t>) => promise<unit>,
  // Creates every index the schema promises for the given chains, then stamps
  // `ready_at` on them. Called once those chains finish backfill. The indexes
  // are committed one at a time so a failure part way through doesn't undo the
  // ones already built; `ready_at` is only written once they all verify.
  finalizeBackfill: (~chainIds: array<ChainId.t>, ~readyAt: Date.t) => promise<unit>,
  // This is to download cache from the database to .envio/cache
  dumpEffectCache: unit => promise<unit>,
  reset: unit => promise<unit>,
  // Update chain metadata. Throws `ConnectionLost` when the connection went:
  // the upsert lands the same however often it is sent.
  setChainMeta: dict<InternalTable.Chains.metaFields> => promise<unknown>,
  // Prune old checkpoints
  pruneStaleCheckpoints: (
    ~safeCheckpoints: CheckpointSequence.checkpointBoundsByChain,
  ) => promise<unit>,
  // Prune stale entity history
  pruneStaleEntityHistory: (
    ~entityConfig: Internal.entityConfig,
    ~safeCheckpoints: CheckpointSequence.checkpointBoundsByChain,
  ) => promise<unit>,
  // Get rollback target checkpoint
  getRollbackTargetCheckpoint: (
    ~reorgChainId: ChainId.t,
    ~lastKnownValidBlockNumber: int,
  ) => promise<option<Internal.checkpointId>>,
  // Get rollback progress diff
  getRollbackProgressDiff: (
    ~floors: RollbackFloors.t,
  ) => promise<
    array<{
      "chain_id": ChainId.t,
      "events_processed_diff": string,
      "new_progress_block_number": int,
    }>,
  >,
  // Rollback data for an entity, as decoded entities rather than storage rows:
  // only the storage knows how it encoded them, so each one decodes its own
  // before handing them back.
  getRollbackData: (
    ~entityConfig: Internal.entityConfig,
    ~floors: RollbackFloors.t,
  ) => promise<(array<rollbackRemoval>, array<Internal.entity>)>,
  // Each chain's committed frontier. `ConnectionLost` when the connection went.
  readFrontier: unit => promise<Frontier.t>,
  // Write batch to storage. Throws `ConnectionLost` when the connection went
  // before anything of the batch committed, and `CommitUncertain` when it went
  // with the COMMIT on its way.
  writeBatch: (
    ~batch: Batch.t,
    ~rollback: option<rollback>,
    // The checkpoints the write creates, changes look their ids up in.
    ~checkpoints: WriteCheckpoints.t,
    ~config: Config.t,
    ~updatedEffectsCache: array<updatedEffectCache>,
    ~updatedEntities: array<updatedEntity>,
    // The addresses registered by the batches this write takes, one handle per
    // batch that registered any.
    ~registeredAddresses: array<AddressRows.registered>,
    // Saved in the same transaction as the blocks that called them.
    ~deliveries: array<delivery>,
    // Chain metadata stale since the last write, persisted in the same
    // transaction so it never races the batch write.
    ~chainMetaData: option<dict<InternalTable.Chains.metaFields>>,
    // Reports each store's write duration (postgres and clickhouse
    // separately), accumulated into the write metrics.
    ~onWrite: (~storage: string, ~timeSeconds: float) => unit,
  ) => promise<unit>,
  // Registers the effects this run creates, as name and mode, and returns the
  // id of each, in the order given. Writes only what no run registered yet.
  registerEffects: (
    ~effects: array<StorageClient.effectRegistration>,
  ) => promise<array<StorageClient.storedEffect>>,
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
// where sending the operation again as it was is safe: a read, an upsert, or a
// batch nothing of which committed.
exception ConnectionLost(string)

// The connection went while a batch's COMMIT was on its way, so the batch may
// have committed or not. Its frontier, read back, says which.
exception CommitUncertain(string)
