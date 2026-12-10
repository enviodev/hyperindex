// Entity and effect table primitives over HostState's in-memory store. State
// mutations route through HostState's domain operations; the write loop and
// capacity/flush coordination live in Writing.

// The scope must match the entity's own: a cross-chain entity has one table on
// the indexer, a per-chain entity one table per chain. Taking the scope
// rather than an optional chain id keeps a dummy chain id unrepresentable.
let getInMemTable = (
  state: HostState.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
): InMemoryTable.Entity.t =>
  switch scope {
  | CrossChain => state->HostState.entities
  | Chain(chainId) => (state->HostState.getChain(~chainId)).entities
  }->EntityTables.get(~entityName=entityConfig.name)

// The scope a given entity's rows live in when reached from a handler running
// on `chainId`.
let entityScope = (entityConfig: Internal.entityConfig, ~chainId): Internal.chainScope =>
  entityConfig.crossChain ? CrossChain : Chain(chainId)

// The chain a row loaded from storage belongs to, taken off the row so what's
// left matches the entity schema the handlers see. A per-chain entity whose row
// carries no chain id would silently land in the wrong partition, so it throws.
let takeRowScope = (
  entity: Internal.entity,
  ~entityConfig: Internal.entityConfig,
): Internal.chainScope =>
  switch entityConfig.table->Table.getChainIdField {
  | None => CrossChain
  | Some(field) =>
    let row = entity->(Utils.magic: Internal.entity => dict<ChainId.t>)
    switch row->Utils.Dict.dangerouslyGetNonOption(field.fieldName) {
    | Some(chainId) =>
      row->Utils.Dict.deleteInPlace(field.fieldName)
      Chain(chainId)
    | None =>
      JsError.throwWithMessage(
        `Rollback row for the per-chain entity "${entityConfig.name}" with id "${entity.id}" is missing its "${field.fieldName}" value.`,
      )
    }
  }

let getEffectInMemTable = (
  state: HostState.t,
  ~effect: Internal.effect,
  ~scope: Internal.chainScope,
) => state->HostState.effectState->EffectState.getTable(~effect, ~scope)

let hasEffectOutput = (inMemTable: EffectState.effectCacheInMemTable, key) =>
  inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(key)->Option.isSome

// Returns the raw output. The output is itself an option for effects with an
// optional output, so it must never be wrapped in another option here: Some(None)
// is encoded as the nested-option sentinel and would leak to the handler.
let getEffectOutputUnsafe = (
  inMemTable: EffectState.effectCacheInMemTable,
  key,
): Internal.effectOutput =>
  switch inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(key) {
  | Some({output}) => output
  | None => %raw(`undefined`)
  }

// Records a handler output. Persisted on the next write only when shouldCache;
// otherwise kept in memory (re-run on a later miss) but never written to the db.
let setEffectOutput = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId,
  ~checkpointId,
  ~cacheKey,
  ~output,
  ~shouldCache,
) => {
  switch inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(cacheKey) {
  | Some(_) => ()
  | None => inMemTable.changesCount = inMemTable.changesCount +. 1.
  }
  inMemTable.dict->Dict.set(cacheKey, {output, chainId, checkpointId})
  if shouldCache {
    inMemTable.idsToStore->Array.push(cacheKey)->ignore
  }
}

// Seeds an entry from a db read. Stamped with loadedFromDbCheckpointId so it's
// always droppable (re-readable from the db) and never re-persisted.
let initEffectOutputFromDb = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId,
  ~cacheKey,
  ~output,
) =>
  if inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(cacheKey)->Option.isNone {
    inMemTable.changesCount = inMemTable.changesCount +. 1.
    inMemTable.dict->Dict.set(
      cacheKey,
      {output, chainId, checkpointId: Internal.loadedFromDbCheckpointId},
    )
  }

// Frees committed entries (re-readable from the db, or re-runnable for
// cache:false). Uncommitted entries stay warm. With keepLoadedFromDb, entries
// seeded from a db read are spared. Mirrors entity dropCommittedChanges.
let dropCommittedEffects = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~committedFrontier: Frontier.t,
  ~keepLoadedFromDb,
) => {
  let keysToDelete = []
  inMemTable.dict->Utils.Dict.forEachWithKey(({chainId, checkpointId}, key) => {
    if (
      !(checkpointId > committedFrontier->Frontier.get(chainId)) &&
      !(keepLoadedFromDb && checkpointId == Internal.loadedFromDbCheckpointId)
    ) {
      keysToDelete->Array.push(key)
    }
  })
  keysToDelete->Array.forEach(key => inMemTable.dict->Utils.Dict.deleteInPlace(key))
  inMemTable.changesCount = inMemTable.changesCount -. keysToDelete->Array.length->Int.toFloat
}

let prepareRollbackDiff = async (
  state: HostState.t,
  ~floors: RollbackFloors.t,
  ~progressedChains,
  ~rolledBackAddresses,
  ~committedProgress,
) => {
  let diffFrontier =
    state->HostState.beginRollbackDiff(
      ~floors,
      ~progressedChains,
      ~rolledBackAddresses,
      ~committedProgress,
    )
  let storage = state->HostState.storage
  let sequence = (state->HostState.config).checkpointSequence
  let diffCheckpointId = scope =>
    switch sequence->CheckpointSequence.findForScope(diffFrontier, ~scope) {
    | Some(checkpointId) => checkpointId
    | None =>
      JsError.throwWithMessage(
        "Internal error: the rollback returned rows for a chain its diff never moved.",
      )
    }

  let deletedEntities = Dict.make()
  let setEntities = Dict.make()
  let changedEntityIds: array<HostState.changedEntityId> = []

  let _ = await (state->HostState.config).userEntities
  ->Array.map(async entityConfig => {
    let (removals, restoredEntities) = await storage.getRollbackData(~entityConfig, ~floors)

    removals->Array.forEach(({entityId, scope}: Persistence.rollbackRemoval) => {
      deletedEntities->Utils.Dict.push(entityConfig.name, entityId)
      changedEntityIds
      ->Array.push({entityName: entityConfig.name, entityId, scope})
      ->ignore
      state
      ->getInMemTable(~entityConfig, ~scope)
      ->InMemoryTable.Entity.set(
        ~committedCheckpointId=state->HostState.committedCheckpointIdFor(~scope),
        Delete({
          entityId,
          checkpointId: diffCheckpointId(scope),
        }),
      )
    })

    restoredEntities->Array.forEach((entity: Internal.entity) => {
      let scope = entity->takeRowScope(~entityConfig)
      setEntities->Utils.Dict.push(entityConfig.name, entity.id)
      changedEntityIds
      ->Array.push({
        entityName: entityConfig.name,
        entityId: entity.id->EntityId.unsafeOfString,
        scope,
      })
      ->ignore
      state
      ->getInMemTable(~entityConfig, ~scope)
      ->InMemoryTable.Entity.set(
        ~committedCheckpointId=state->HostState.committedCheckpointIdFor(~scope),
        Set({
          entityId: entity.id->EntityId.unsafeOfString,
          checkpointId: diffCheckpointId(scope),
          entity,
        }),
      )
    })
  })
  ->Promise.all

  {
    "diffFrontier": diffFrontier,
    "deletedEntities": deletedEntities,
    "setEntities": setEntities,
    "changedEntityIds": changedEntityIds,
  }
}
