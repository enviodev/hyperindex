// Entity and effect table primitives over HostState's in-memory store. The
// entity tables hold the rows of the batch running only: Rust keeps them
// between batches. What the runtime commits is staged at each batch's end.

// Whether something wants every block's change of the entity's rows in the
// running batch rather than its last.
let keepsEveryChange = (state: HostState.t, ~entityConfig: Internal.entityConfig, ~scope) =>
  state->HostState.onStaged->Option.isSome ||
  // It stores every change there was.
  entityConfig.storage.clickhouse ||
  switch (scope: Internal.chainScope) {
  | Chain(chainId) => state->HostState.historyChainIds->Array.includes(chainId)
  // Any chain's rollback reaches it.
  | CrossChain => state->HostState.historyChainIds->Utils.Array.notEmpty
  }

// The batch's table for the entity, made when it is first reached.
//
// The scope must match the entity's own: a cross-chain entity has one table on
// the indexer, a per-chain entity one table per chain. Taking the scope
// rather than an optional chain id keeps a dummy chain id unrepresentable.
let getInMemTable = (
  state: HostState.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
): InMemoryTable.Entity.t => {
  let tables = state->HostState.entityTables(~scope)
  switch tables->Utils.Dict.dangerouslyGetNonOption(entityConfig.name) {
  | Some(table) => table
  | None =>
    let table = InMemoryTable.Entity.make(
      ~entityConfig,
      ~scope,
      ~keepsEveryChange=state->keepsEveryChange(~entityConfig, ~scope),
    )
    tables->Dict.set(entityConfig.name, table)
    table
  }
}

// The running batch's table for the entity, if it changed some row.
let findInMemTable = (state: HostState.t, ~entityConfig: Internal.entityConfig, ~scope) =>
  state->HostState.entityTables(~scope)->Utils.Dict.dangerouslyGetNonOption(entityConfig.name)

// The scope a given entity's rows live in when reached from a handler running
// on `chainId`.
let entityScope = (entityConfig: Internal.entityConfig, ~chainId): Internal.chainScope =>
  entityConfig.crossChain ? CrossChain : Chain(chainId)

let scopeSuffix = (scope: Internal.chainScope) =>
  switch scope {
  | CrossChain => ""
  | Chain(chainId) => `.${chainId->ChainId.toString}`
  }

// What the metrics call a read of the entity's rows by id.
let getByIdOperation = (entityConfig: Internal.entityConfig, ~scope) =>
  `${entityConfig.name}.get${scope->scopeSuffix}`

let getEffectInMemTable = (
  state: HostState.t,
  ~effect: Internal.effect,
  ~scope: Internal.chainScope,
) => state->HostState.effectState->EffectState.getTable(~effect, ~scope)

let hasEffectOutput = (inMemTable: EffectState.effectCacheInMemTable, key) =>
  inMemTable.entries->Map.has(key)

// Returns the raw output. The output is itself an option for effects with an
// optional output, so it must never be wrapped in another option here: Some(None)
// is encoded as the nested-option sentinel and would leak to the handler.
let getEffectOutputUnsafe = (
  inMemTable: EffectState.effectCacheInMemTable,
  key,
): Internal.effectOutput =>
  switch inMemTable.entries->Map.get(key) {
  | Some({output}) => output
  | None => %raw(`undefined`)
  }

// Records a handler output, in memory. An event that is stored with it persists it.
let setEffectOutput = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId,
  ~block: ChangeBlock.t,
  ~cacheKey,
  ~output,
  ~shouldCache,
  ~usedOutputs,
) =>
  inMemTable.entries->Map.set(
    cacheKey,
    {output, chainId, block, isReadFromDb: false, isToBeStored: shouldCache, usedOutputs},
  )

// An event that used the output is stored, and with it what `cache: true` is to keep:
// the output, and those of the effects its effect called.
let rec storeEffectOutput = ({outputs, cacheKey} as used: EffectState.usedOutput) => {
  used.isStored = true
  switch outputs.entries->Map.get(cacheKey) {
  | Some(entry) =>
    if entry.isToBeStored {
      entry.isToBeStored = false
      outputs.itemsToStore->Map.set(cacheKey, {id: cacheKey, output: entry.output})
    }
    let {usedOutputs} = entry
    entry.usedOutputs = []
    usedOutputs->Array.forEach(storeEffectOutput)
  | None => ()
  }
}

// Seeds an entry from a db read, never re-persisted. `block` is LoadedFromDb,
// always droppable as the db has it, or the block of the event an early run read
// it for.
let initEffectOutputFromDb = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId,
  ~block: ChangeBlock.t,
  ~cacheKey,
  ~output,
) =>
  if !(inMemTable->hasEffectOutput(cacheKey)) {
    inMemTable.entries->Map.set(
      cacheKey,
      {output, chainId, block, isReadFromDb: true, isToBeStored: false, usedOutputs: []},
    )
  }

// An early run found the output in memory, where a later run of its event is to find
// it too: it stays until that event's block is written. An entry of
// another chain's block is left as it is.
let keepEffectOutputFor = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~chainId: ChainId.t,
  ~block: ChangeBlock.t,
  key,
) =>
  switch inMemTable.entries->Map.get(key) {
  | Some(entry)
    if entry.block === LoadedFromDb || (entry.chainId === chainId && entry.block < block) =>
    inMemTable.entries->Map.set(key, {...entry, chainId, block})
  | _ => ()
  }

// Frees committed entries (re-readable from the db, or re-runnable for
// cache:false). Uncommitted entries stay warm. With keepLoadedFromDb, entries
// seeded from a db read are spared.
let dropCommittedEffects = (
  inMemTable: EffectState.effectCacheInMemTable,
  ~writtenBlocks: WrittenBlocks.t,
  ~keepLoadedFromDb,
) =>
  inMemTable.entries->Map.forEachWithKey(({chainId, block, isReadFromDb}, key) =>
    if (
      writtenBlocks->WrittenBlocks.includes(~chainId, ~block) &&
      !(keepLoadedFromDb && isReadFromDb) &&
      // It landed after its block's batch was staged.
      !(inMemTable.itemsToStore->Map.has(key))
    ) {
      inMemTable.entries->Map.delete(key)->ignore
    }
  )

// The cache:true outputs set since the last batch was staged. The entries stay
// warm, dropped once committed like an entity's.
let takeUnstagedEffects = (state: HostState.t): array<Persistence.updatedEffectCache> => {
  let cache = state->HostState.storedEffectCaches
  let acc = []
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable => {
    let {itemsToStore, effect, invalidationsCount, scope, table} = inMemTable
    if itemsToStore->Map.size > 0 {
      let items = itemsToStore->Map.values->Array.fromIterator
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
    inMemTable.itemsToStore = Map.make()
    inMemTable.invalidationsCount = 0
  })
  acc
}

// Notes what an event left in a row, for whoever is told what each batch changed.
let recordChange = (
  state: HostState.t,
  ~entityConfig: Internal.entityConfig,
  ~scope,
  ~chainId,
  ~block,
  ~entityId: EntityId.t,
  ~key,
  row: Null.t<Internal.entity>,
) =>
  state
  ->getInMemTable(~entityConfig, ~scope)
  ->InMemoryTable.Entity.set(
    key,
    switch row->Null.toOption {
    | Some(entity) => Set({entityId, entity, chainId, block})
    | None => Delete({entityId, chainId, block})
    },
  )

// Stages everything the batch's handlers changed for the runtime to commit.
// The rows stay in Rust from here, so the batch's own are dropped.
let stageBatch = (state: HostState.t, ~batch: Batch.t): Runtime.staged => {
  let config = state->HostState.config
  let updatedEntities = []
  state->HostState.eachEntityTable(({entityConfig, scope} as table) => {
    switch table->InMemoryTable.Entity.changes {
    | [] => ()
    | changes =>
      updatedEntities->Array.push(({entityConfig, scope, changes}: Persistence.updatedEntity))
    }
  })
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
    // Rust has the rows whose runs it plans.
    ~updatedEntities=state->HostState.plansRunsInRust ? [] : updatedEntities,
    ~deliveries=state->HostState.stageDeliveries(~batch),
    ~effectCaches=state->takeUnstagedEffects,
  )
  switch state->HostState.onStaged {
  | Some(onStaged) => onStaged(~batch, ~updatedEntities)
  | None => ()
  }
  state->HostState.resetEntityTables
  staged
}

let getEffectsCount = (state: HostState.t) => {
  let total = ref(0)
  state
  ->HostState.effectState
  ->EffectState.forEach(({entries}) => total := total.contents + entries->Map.size)
  total.contents->Int.toFloat
}

// Drops committed effect entries across all tables. With keepLoadedFromDb,
// entries seeded from a db read are spared.
let dropCommittedEffectEntries = (state: HostState.t, ~keepLoadedFromDb) => {
  let writtenBlocks = state->HostState.writtenBlocks
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable =>
    inMemTable->dropCommittedEffects(~writtenBlocks, ~keepLoadedFromDb)
  )
}

// Frees committed effect outputs once there are as many as the in-memory
// objects target: those handlers computed first, sparing entries a db read
// seeded (explicitly requested, so likelier to be read again), then those
// too. Entity rows are kept, and freed, in Rust.
let freeCommittedEffects = (state: HostState.t) =>
  if state->getEffectsCount >= state->HostState.inMemoryObjectsTarget {
    state->dropCommittedEffectEntries(~keepLoadedFromDb=true)
    if state->getEffectsCount >= state->HostState.inMemoryObjectsTarget {
      state->dropCommittedEffectEntries(~keepLoadedFromDb=false)
    }
  }
