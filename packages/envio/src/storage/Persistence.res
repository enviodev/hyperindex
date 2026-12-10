// The type reflects an cache table in the db
// It might be present even if the effect is not used in the application.
// `initialState.cache` is keyed by `tableName` (the full cache address), so a
// cross-chain and a chain-scoped cache for the same effect are tracked
// independently.
type effectCacheRecord = {
  effectName: string,
  scope: Internal.chainScope,
  tableName: string,
  // Number of rows in the table
  mutable count: int,
}

// Where a chain stands, as its row in the storage holds it.
type chainProgress = {
  id: ChainId.t,
  startBlock: int,
  endBlock: option<int>,
  maxReorgDepth: int,
  progressBlockNumber: int,
  progressBlockTime: option<int>,
  numEventsProcessed: float,
  firstEventBlockNumber: option<int>,
  timestampCaughtUpToHeadOrEndblock: option<Date.t>,
  sourceBlockNumber: int,
}

type initialChainState = {
  ...chainProgress,
  // Every address the chain indexes, columnar — config-declared and dynamically
  // registered alike. The chain's address store seeds straight from it.
  addressRows: AddressRows.seedRows,
}

let withAddressRows = (progress: chainProgress, addressRows): initialChainState => {
  id: progress.id,
  startBlock: progress.startBlock,
  endBlock: progress.endBlock,
  maxReorgDepth: progress.maxReorgDepth,
  progressBlockNumber: progress.progressBlockNumber,
  progressBlockTime: progress.progressBlockTime,
  numEventsProcessed: progress.numEventsProcessed,
  firstEventBlockNumber: progress.firstEventBlockNumber,
  timestampCaughtUpToHeadOrEndblock: progress.timestampCaughtUpToHeadOrEndblock,
  sourceBlockNumber: progress.sourceBlockNumber,
  addressRows,
}

type initialState = {
  // On a resume this is what the database holds, not what the config would
  // derive — the ids must never reshuffle under stored rows.
  contractMapping: ContractMapping.t,
  cache: dict<effectCacheRecord>,
  chains: array<initialChainState>,
  // Where each chain's checkpoint sequence stands in the database.
  checkpointFrontier: Frontier.t,
  // Needed to keep reorg detection logic between restarts
  reorgCheckpoints: array<Internal.reorgCheckpoint>,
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
  // The id each chain's diff rows are stamped with: the first after what that
  // chain has committed.
  diffFrontier: Frontier.t,
  // The same ids as checkpoint rows. Postgres ignores these.
  diffCheckpoints: array<InternalTable.Checkpoints.diffCheckpoint>,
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
  // blocks it never re-indexed. Also what `RollbackCommit.fire` reports once
  // the diff is durably written.
  progressedChains: array<InternalTable.Chains.progressedChain>,
}

// Where a write leaves each chain's sequence. A rollback's diff rows sit on
// chains the batch may not have progressed at all, so the write reaches them too.
let writtenFrontier = (~batch: Batch.t, ~rollback: option<rollback>) =>
  switch rollback {
  | Some({diffFrontier}) => Frontier.mergeMax(batch->Batch.checkpointFrontier, diffFrontier)
  | None => batch->Batch.checkpointFrontier
  }

// One flush group: the changes an entity accumulated within a single chain
// scope. A per-chain entity contributes one group per chain, and the scope is
// what stamps the chain id onto the rows — it's never re-derived downstream.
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
    ~config: Config.t,
    ~updatedEffectsCache: array<updatedEffectCache>,
    ~updatedEntities: array<updatedEntity>,
    // The addresses registered by the batches this write takes, one handle per
    // batch that registered any.
    ~registeredAddresses: array<AddressRows.registered>,
    // Chain metadata stale since the last write, persisted in the same
    // transaction so it never races the batch write.
    ~chainMetaData: option<dict<InternalTable.Chains.metaFields>>,
    // Reports each store's write duration (postgres and clickhouse
    // separately), accumulated into the write metrics.
    ~onWrite: (~storage: string, ~timeSeconds: float) => unit,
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
