// Rust owns the writes (`cli/src/processing/writing.rs`): when to write, the
// retries and the prunes. JavaScript keeps the in-memory store, stages what a
// write takes from it when Rust asks, and frees it once the write commits.
// Processing waits here while the store is full.

// What a write the indexer stops on reports, whatever failed under it.
let writeFailedMsg = "Failed writing batch to the database"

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
  state
  ->HostState.unwrittenBatches
  ->Array.forEach(batch => {
    total := total.contents +. batch.totalBatchSize->Int.toFloat
  })
  total.contents
}

// Uncommitted entity/effect changes plus unwritten batch items at which
// processing must wait for the cycle to free capacity.
let isAtChangesLimit = (state: HostState.t) =>
  state->getChangesCount >= state->HostState.inMemoryObjectsTarget

let waitForCapacity = (state: HostState.t): promise<unit> =>
  Promise.make((resolve, _) => {
    state->HostState.addCapacityWaiter(resolve)
  })

// Captures the cache:true outputs to persist. The dict is left intact: entries
// stay warm and are reclaimed later by dropCommittedEffects once committed.
let snapshotEffects = (state: HostState.t): array<Persistence.updatedEffectCache> => {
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

// Holds a batch whose handlers ran until a write Rust starts takes it.
let queueBatch = (state: HostState.t, ~batch: Batch.t) =>
  state->HostState.queueUnwrittenBatch({
    totalBatchSize: batch.totalBatchSize,
    items: (state->HostState.config).enableRawEvents ? batch.items : [],
  })

// Stages what the write Rust is making takes: the changes of blocks up to
// `upToBlocks` past `writtenBlocks`, the raw events of its `batches` oldest
// unwritten batches and the effect cache outputs to persist.
let stage = (
  state: HostState.t,
  ~batches,
  ~checkpoints,
  ~diffCheckpoints,
  ~writtenBlocks,
  ~upToBlocks,
  ~history,
  ~registeredAddresses,
) => {
  let writtenBlocks = writtenBlocks->WrittenBlocks.fromRuntime
  let upToBlocks = upToBlocks->WrittenBlocks.fromRuntime
  let history = history->HistoryPolicy.fromRuntime
  let updatedEntities = []
  state->HostState.eachEntityTable((~entityConfig, ~scope, ~table) => {
    let changes = table->InMemoryTable.Entity.snapshotChanges(~writtenBlocks, ~upToBlocks)
    if changes->Utils.Array.notEmpty {
      updatedEntities->Array.push(
        (
          {
            entityConfig,
            scope,
            changes,
            shouldSaveHistory: history->HistoryPolicy.forScope(~scope),
          }: Persistence.updatedEntity
        ),
      )
    }
  })
  let items = []
  state
  ->HostState.takeUnwrittenBatches(~count=batches)
  ->Array.forEach(batch => items->Array.pushMany(batch.items))
  // The batches taken no longer hold processing back.
  state->HostState.wakeCapacityWaiters
  (state->HostState.storage).stageWrite(
    ~write={checkpoints, diffCheckpoints, registeredAddresses},
    ~config=state->HostState.config,
    ~updatedEffectsCache=snapshotEffects(state),
    ~updatedEntities,
    ~items,
  )
}

// A write committed: what it carried leaves memory as capacity needs it, and
// whatever waits on capacity looks again.
let commit = (state: HostState.t, ~writtenBlocks) => {
  state->HostState.markCommitted(~writtenBlocks=writtenBlocks->WrittenBlocks.fromRuntime)
  state->HostState.wakeCapacityWaiters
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
    inMemTable->InMemoryStore.dropCommittedEffects(~writtenBlocks, ~keepLoadedFromDb)
  )
}

// Blocks until the store holds fewer changes than the in-memory objects target,
// freeing committed changes first and awaiting the writes as a last resort.
let rec awaitCapacityLoop = async (state: HostState.t) => {
  // A stopped indexer frees no capacity, so bail instead of waiting on a
  // commit that won't come.
  if !(state->HostState.isStopped) && state->isAtChangesLimit {
    // Drop committed writes first, sparing db-loaded entries (explicitly
    // requested, so likelier to be read again).
    state->dropCommitted(~keepLoadedFromDb=true)

    // Still over: drop the db-loaded entries too.
    if state->isAtChangesLimit {
      state->dropCommitted(~keepLoadedFromDb=false)
    }

    // Still over: what's left is uncommitted. Only wait if a batch no write
    // has taken yet can free it; otherwise (e.g. a large rollback diff with no batch) waiting
    // would deadlock, so let processing proceed.
    if state->isAtChangesLimit && state->HostState.unwrittenBatches->Utils.Array.notEmpty {
      await state->waitForCapacity
      await state->awaitCapacityLoop
    }
  }
}

// Only the over-limit path is a real stall. Timing every call would charge each
// batch the microtask hop of awaiting an already-resolved promise, which reads
// as storage backpressure that isn't there.
let awaitCapacity = async (state: HostState.t) =>
  if state->isAtChangesLimit {
    let clock = state->HostState.clock
    let timeRef = clock->Clock.readTimeRef
    await state->awaitCapacityLoop
    state->HostState.recordStalledOnStorageWrite(~seconds=clock->Clock.secondsSince(timeRef))
  }
