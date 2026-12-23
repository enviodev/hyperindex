// Entity and effect table primitives over HostState's in-memory store. State
// mutations route through HostState's domain operations; what the runtime
// commits is staged at each batch's end.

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
  ~block: ChangeBlock.t,
  ~cacheKey,
  ~output,
  ~shouldCache,
) => {
  switch inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(cacheKey) {
  | Some(_) => ()
  | None => inMemTable.changesCount = inMemTable.changesCount +. 1.
  }
  inMemTable.dict->Dict.set(cacheKey, {output, chainId, block})
  if shouldCache {
    inMemTable.idsToStore->Array.push(cacheKey)->ignore
  }
}

// Seeds an entry from a db read. Stamped as loaded from the db so it's always
// droppable (re-readable from the db) and never re-persisted.
let initEffectOutputFromDb = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId,
  ~cacheKey,
  ~output,
) =>
  if inMemTable.dict->Utils.Dict.dangerouslyGetNonOption(cacheKey)->Option.isNone {
    inMemTable.changesCount = inMemTable.changesCount +. 1.
    inMemTable.dict->Dict.set(cacheKey, {output, chainId, block: LoadedFromDb})
  }

// Frees committed entries (re-readable from the db, or re-runnable for
// cache:false). Uncommitted entries stay warm. With keepLoadedFromDb, entries
// seeded from a db read are spared. Mirrors entity dropCommittedChanges.
let dropCommittedEffects = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~writtenBlocks: WrittenBlocks.t,
  ~keepLoadedFromDb,
) => {
  let keysToDelete = []
  inMemTable.dict->Utils.Dict.forEachWithKey(({chainId, block}, key) => {
    if (
      writtenBlocks->WrittenBlocks.includes(~chainId, ~block) &&
        !(keepLoadedFromDb && block === LoadedFromDb)
    ) {
      keysToDelete->Array.push(key)
    }
  })
  keysToDelete->Array.forEach(key => inMemTable.dict->Utils.Dict.deleteInPlace(key))
  inMemTable.changesCount = inMemTable.changesCount -. keysToDelete->Array.length->Int.toFloat
}

// Resets what the store holds of the chains `bounds` names and loads what the
// rollback restores: the rows changed above `bounds`, as each stood at its
// chain's bound. They are staged with the batch that carries the rollback.
let loadRollback = async (
  state: HostState.t,
  ~bounds: StorageClient.frontier,
  ~committedProgress,
) => {
  state->HostState.beginRollback(~chainIds=bounds.chainIds, ~committedProgress)
  let storage = state->HostState.storage

  let deletedEntities = Dict.make()
  let setEntities = Dict.make()
  let changedEntityIds: array<HostState.changedEntityId> = []

  // A cross-chain row is rolled back with every chain, so any of them says
  // whether it is written.
  let chainIdOf = (scope: Internal.chainScope) =>
    switch scope {
    | Chain(chainId) => chainId
    | CrossChain => bounds.chainIds->Array.getUnsafe(0)
    }

  let _ = await (state->HostState.config).userEntities
  ->Array.map(async entityConfig => {
    let (removals, restoredEntities) = await storage.getRollbackData(~entityConfig, ~bounds)

    removals->Array.forEach(({entityId, scope}: Persistence.rollbackRemoval) => {
      deletedEntities->Utils.Dict.push(entityConfig.name, entityId)
      changedEntityIds
      ->Array.push({entityName: entityConfig.name, entityId, scope})
      ->ignore
      state
      ->getInMemTable(~entityConfig, ~scope)
      ->InMemoryTable.Entity.set(Delete({entityId, chainId: scope->chainIdOf, block: RollbackDiff}))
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
        Set({
          entityId: entity.id->EntityId.unsafeOfString,
          entity,
          chainId: scope->chainIdOf,
          block: RollbackDiff,
        }),
      )
    })
  })
  ->Promise.all

  {
    "deletedEntities": deletedEntities,
    "setEntities": setEntities,
    "changedEntityIds": changedEntityIds,
  }
}

// The cache:true outputs set since the last batch was staged. The entries stay
// warm, dropped once committed like an entity's.
let takeUnstagedEffects = (state: HostState.t): array<Persistence.updatedEffectCache> => {
  let cache = state->HostState.storedEffectCaches
  let acc = []
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable => {
    let {idsToStore, dict, effect, invalidationsCount, scope, table} = inMemTable
    switch idsToStore {
    | [] => ()
    | ids =>
      let items = ids->Array.map((id): Internal.effectCacheItem => {
        id,
        output: (dict->Dict.getUnsafe(id)).output,
      })
      let effectName = effect.name
      let tableName = table.tableName
      let effectCacheRecord = switch cache->Utils.Dict.dangerouslyGetNonOption(tableName) {
      | Some(c) => c
      | None =>
        let c: Persistence.effectCacheRecord = {effectName, scope, tableName, count: 0}
        cache->Dict.set(tableName, c)
        c
      }
      let shouldInitialize = effectCacheRecord.count === 0
      effectCacheRecord.count = effectCacheRecord.count + items->Array.length - invalidationsCount
      inMemTable->EffectState.commitCacheCount(~count=effectCacheRecord.count)
      acc
      ->Array.push(
        (
          {
            table,
            itemSchema: effect.storageMeta.itemSchema,
            items,
            shouldInitialize,
          }: Persistence.updatedEffectCache
        ),
      )
      ->ignore
    }
    inMemTable.idsToStore = []
    inMemTable.invalidationsCount = 0
  })
  acc
}

// Stages everything the batch's handlers changed for the runtime to commit.
let stageBatch = (state: HostState.t, ~batch: Batch.t): Runtime.staged => {
  let config = state->HostState.config
  let updatedEntities = []
  state->HostState.eachEntityTable((~entityConfig, ~scope, ~table) =>
    switch table->InMemoryTable.Entity.takeUnstagedChanges {
    | [] => ()
    | changes =>
      updatedEntities->Array.push(({entityConfig, scope, changes}: Persistence.updatedEntity))
    }
  )
  // A log `event_id` can't hold is warned about when its batch is processed.
  let rawEvents = if config.enableRawEvents {
    batch.items
    ->RawEvent.eventItemsOnePerLog(~keep=RawEvent.logIndexFitsEventId)
    ->Array.map(item => config.ecosystem.toRawEvent(item->Internal.castUnsafeEventItem))
  } else {
    []
  }
  let staged = (state->HostState.stageBatch)(
    ~batch,
    ~rawEvents,
    ~updatedEntities,
    ~deliveries=state->HostState.stageDeliveries(~batch),
    ~effectCaches=state->takeUnstagedEffects,
  )
  switch state->HostState.onStaged {
  | Some(onStaged) => onStaged(~batch, ~updatedEntities)
  | None => ()
  }
  staged
}

let getChangesCount = (state: HostState.t) => {
  let total = ref(0.)
  state->HostState.eachEntityTable((~entityConfig as _, ~scope as _, ~table) => {
    total := total.contents +. table.changesCount
  })
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable => {
    total := total.contents +. inMemTable.changesCount
  })
  total.contents
}

// Drops committed entity and effect entries across all tables. With
// keepLoadedFromDb, entries seeded from a db read are spared.
let dropCommitted = (state: HostState.t, ~keepLoadedFromDb) => {
  let writtenBlocks = state->HostState.writtenBlocks
  state->HostState.eachEntityTable((~entityConfig as _, ~scope as _, ~table) =>
    table->InMemoryTable.Entity.dropCommittedChanges(~writtenBlocks, ~keepLoadedFromDb)
  )
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable =>
    inMemTable->dropCommittedEffects(~writtenBlocks, ~keepLoadedFromDb)
  )
}

// Frees what is committed once the store holds as many changes as the
// in-memory objects target: the writes first, sparing entries a db read
// seeded (explicitly requested, so likelier to be read again), then those too.
let freeCommitted = (state: HostState.t) =>
  if state->getChangesCount >= state->HostState.inMemoryObjectsTarget {
    state->dropCommitted(~keepLoadedFromDb=true)
    if state->getChangesCount >= state->HostState.inMemoryObjectsTarget {
      state->dropCommitted(~keepLoadedFromDb=false)
    }
  }
