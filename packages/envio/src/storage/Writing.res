// The write loop: drains the processed-batch queue and staged chain metadata to
// storage off the processing path. A peer to ChainFetching/BatchProcessing/
// Rollback, but data-driven — `schedule` kicks a single write fiber whenever
// there's pending work, and processing waits on it through awaitCapacity/flush.
// State mutations go through IndexerState's domain operations.

let getChangesCount = (state: IndexerState.t) => {
  let total = ref(0.)
  state->IndexerState.eachEntityTable((~entityConfig as _, ~scope as _, ~table) => {
    total := total.contents +. table.changesCount
  })
  state
  ->IndexerState.effectState
  ->EffectState.forEach(inMemTable => {
    total := total.contents +. inMemTable.changesCount
  })
  state
  ->IndexerState.processedBatches
  ->Array.forEach(batch => {
    total := total.contents +. batch.totalBatchSize->Int.toFloat
  })
  total.contents
}

// EXPERIMENT: bytes of changes the entity store holds unwritten at which
// processing waits for a write, unless ENVIO_EXPERIMENT_PENDING_BYTES says
// otherwise.
%%private(
  let pendingBytesTarget: float = %raw(`Number(process.env.ENVIO_EXPERIMENT_PENDING_BYTES) || 256 * 1024 * 1024`)
)

// Uncommitted entity/effect changes plus unwritten batch items at which
// processing must wait for the cycle to free capacity.
let isAtChangesLimit = (state: IndexerState.t) =>
  state->getChangesCount >= state->IndexerState.inMemoryObjectsTarget ||
    switch (state->IndexerState.storage).entityStore {
    | Some(entityStore) => entityStore.pendingBytes() >= pendingBytesTarget
    | None => false
    }

let waitForCommit = (state: IndexerState.t): promise<unit> =>
  Promise.make((resolve, _) => {
    state->IndexerState.addCommitWaiter(resolve)
  })

// Captures the cache:true outputs to persist. The dict is left intact — entries
// stay warm and are reclaimed later by dropCommittedEffects once committed.
let snapshotEffects = (state: IndexerState.t): array<Persistence.updatedEffectCache> => {
  let cache = state->IndexerState.storedEffectCaches
  let acc = []
  state
  ->IndexerState.effectState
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

// False when the indexer stopped while the database was away. The write is then
// left unwritten and the loop ends as on a failed one, so nothing queued behind
// it lands and nothing claims progress past it.
let writeUntilCommitted = async (state: IndexerState.t, ~operation, write) =>
  switch await state->ConnectionRetry.retryUntilReachable(~operation, write) {
  | Some() => true
  | None =>
    state->IndexerState.abandonWrites
    false
  }

// The chains whose frontier the batch moves, with where it moves them.
let movedFrontier = (state: IndexerState.t, ~writtenFrontier) => {
  let committed = state->IndexerState.committedFrontier
  writtenFrontier
  ->Frontier.entries
  ->Array.filter(((chainId, checkpointId)) =>
    committed
    ->Frontier.find(chainId)
    ->Option.mapOr(true, committedId => committedId != checkpointId)
  )
}

let landingUnknownMsg = "The connection to the database was lost while a batch was being saved, and the database does not show whether it was. Start the indexer again: it resumes from the last block it saved."

// A batch commits in one transaction, so the chains it moves either all hold
// its checkpoint or none does. Anything else means another writer, and the
// batch is neither written again nor taken as saved.
let hasBatchLanded = async (state: IndexerState.t, ~moved) => {
  let stored = await (state->IndexerState.storage).readFrontier()
  let landed =
    moved->Array.filter(((chainId, checkpointId)) =>
      stored->Frontier.find(chainId)->Option.mapOr(false, storedId => storedId == checkpointId)
    )
  switch landed->Array.length {
  | 0 => false
  | count if count == moved->Array.length => true
  | _ => JsError.throwWithMessage(landingUnknownMsg)
  }
}

let runOneWrite = async (state: IndexerState.t) => {
  let storage = state->IndexerState.storage
  let config = state->IndexerState.config

  // Snapshot before the await: the batch write reads this later, in-transaction.
  let chainMetaData = state->IndexerState.takeChainMetaSnapshot

  switch state->IndexerState.processedBatches {
  | [] =>
    // Metadata only: a cheap upsert, still serialized by the single write loop.
    switch chainMetaData {
    | Some(chainsData) =>
      let _ = await state->writeUntilCommitted(~operation="chain metadata write", () =>
        storage.setChainMeta(chainsData)->Utils.Promise.ignoreValue
      )
    | None => ()
    }
  | _ =>
    let batch = state->IndexerState.drainBatchRun

    let rollback = state->IndexerState.takeRollback

    // Entity changes above it stay queued for the next write.
    let writtenFrontier = Persistence.writtenFrontier(~batch, ~rollback)

    let entityStore = storage.entityStore
    let pendingStages = batch.pendingStages->Option.getOr([])
    let updatedEntities = []
    // EXPERIMENT: the groups the entity store holds, each with its stages.
    let pendingGroups: dict<Persistence.updatedEntity> = Dict.make()
    pendingStages->Array.forEach(({stage, groups}) =>
      groups->Array.forEach(((entityConfig, scope)) => {
        let key = `${entityConfig.name}:${scope
          ->Internal.chainScopeChainId
          ->Option.mapOr("", ChainId.toString)}`
        switch pendingGroups->Utils.Dict.dangerouslyGetNonOption(key) {
        | Some({pendingStages: stages}) => stages->Array.push(stage)
        | _ =>
          let update: Persistence.updatedEntity = {
            entityConfig,
            scope,
            changes: [],
            shouldSaveHistory: batch.history->HistoryPolicy.forScope(~scope),
            pendingStages: [stage],
          }
          pendingGroups->Dict.set(key, update)
          updatedEntities->Array.push(update)
        }
      })
    )
    state->IndexerState.eachEntityTable((~entityConfig, ~scope, ~table) => {
      // What the entity store keeps waits in the table for its batch to pend.
      let kept = switch entityStore {
      | Some(entityStore) => entityStore.keeps(entityConfig)
      | None => false
      }
      let changes = kept
        ? []
        : table->InMemoryTable.Entity.snapshotChanges(
            ~committedCheckpointId=state->IndexerState.committedCheckpointIdFor(~scope),
            ~upToCheckpointId=config.checkpointSequence->CheckpointSequence.forScope(
              writtenFrontier,
              ~scope,
            ),
          )
      if changes->Utils.Array.notEmpty {
        updatedEntities->Array.push(
          (
            {
              entityConfig,
              scope,
              changes,
              shouldSaveHistory: batch.history->HistoryPolicy.forScope(~scope),
            }: Persistence.updatedEntity
          ),
        )
      }
    })
    let updatedEffectsCache = snapshotEffects(state)
    let registeredAddresses = batch.registeredAddresses

    let writtenEntityNames = Utils.Set.make()
    updatedEntities->Array.forEach(({entityConfig}) =>
      writtenEntityNames->Utils.Set.add(entityConfig.name)->ignore
    )
    let pruneTargets = PruneStaleHistory.select(
      state,
      ~writtenEntityNames,
      ~isRollback=rollback->Option.isSome,
    )

    // The prune runs concurrently with the batch write, but only for entities
    // absent from it, so they never touch the same history table. Both must be
    // awaited before the next write starts, otherwise a still-running prune
    // could overlap the next batch's history writes and lose an anchor (which
    // breaks a later rollback). Rollback writes touch every history table, so
    // they get no concurrent prune at all.
    // A COMMIT cut off on its way may have landed. The next attempt looks for
    // the batch first and writes it only if it is not there: written twice, it
    // would store its history and checkpoints twice.
    let moved = state->movedFrontier(~writtenFrontier)
    let mayHaveLanded = ref(false)
    let (isCommitted, ()) = await Promise.all2((
      state->writeUntilCommitted(~operation="batch write", async () =>
        if mayHaveLanded.contents && (await state->hasBatchLanded(~moved)) {
          ()
        } else {
          switch await storage.writeBatch(
            ~batch,
            ~rollback,
            ~config,
            ~updatedEntities,
            ~registeredAddresses,
            ~updatedEffectsCache,
            ~chainMetaData,
            ~onWrite=(~storage, ~timeSeconds) =>
              state->IndexerState.recordStorageWrite(~storage, ~timeSeconds),
          ) {
          | () => ()
          | exception Persistence.CommitUncertain(_) if moved->Utils.Array.isEmpty =>
            JsError.throwWithMessage(landingUnknownMsg)
          | exception Persistence.CommitUncertain(message) =>
            mayHaveLanded := true
            throw(Persistence.ConnectionLost(message))
          // Kept from the arm below, which would look for the batch over the
          // connection that just went. The retry looks for it first only if an
          // earlier attempt's COMMIT may have landed; otherwise it writes again.
          | exception (Persistence.ConnectionLost(_) as exn) => throw(exn)
          // A COMMIT cut off on its way can reach the server after the batch
          // was looked for. Writing it again then waits on that transaction's
          // rows and collides with it on the checkpoint key once it commits,
          // so the batch is looked for once more.
          | exception exn if mayHaveLanded.contents =>
            if !(await state->hasBatchLanded(~moved)) {
              throw(exn)
            }
          }
        }
      ),
      PruneStaleHistory.runConcurrent(state, ~targets=pruneTargets),
    ))

    if isCommitted {
      state->IndexerState.markCommitted(~writtenFrontier)
      switch (entityStore, pendingStages->Array.at(-1)) {
      | (Some(entityStore), Some({stage})) => entityStore.settle(stage)
      | _ => ()
      }

      switch rollback {
      | Some({progressedChains}) if RollbackCommit.callbacks->Utils.Array.notEmpty =>
        await RollbackCommit.fire(~progressedChains)
      | _ => ()
      }

      // Entities starved of the concurrent prune (eg written in every batch) are
      // pruned here with no other pg writer running.
      await PruneStaleHistory.runForced(state, ~targets=pruneTargets)
    }
  }
}

let hasPendingWrite = (state: IndexerState.t) =>
  state->IndexerState.processedBatches->Utils.Array.notEmpty || state->IndexerState.chainMetaDirty

let runWriteLoop = async (state: IndexerState.t) => {
  while state->hasPendingWrite && !(state->IndexerState.hasFailedWrite) {
    try {
      await runOneWrite(state)
      state->IndexerState.wakeCommitWaiters
    } catch {
    | exn => state->IndexerState.recordWriteFailure(exn)
    }
  }
  state->IndexerState.endWriteFiber
  state->IndexerState.wakeCommitWaiters
}

// Kicks the single write fiber if there's pending work and one isn't running.
// A stopped indexer hands its storage over (a resumed indexer, or a dropped test
// schema), so a throttled metadata write firing after the stop must not start.
let schedule = (state: IndexerState.t) =>
  if (
    !(state->IndexerState.isStopped) &&
    state->IndexerState.writeFiber->Option.isNone &&
    !(state->IndexerState.hasFailedWrite) &&
    state->hasPendingWrite
  ) {
    state->IndexerState.beginWriteFiber(runWriteLoop(state))
  }

// Stages chain metadata and throttles a metadata-only write when no batches flow.
let setChainMeta = (state: IndexerState.t, chainsData: dict<InternalTable.Chains.metaFields>) => {
  state->IndexerState.stageChainMeta(chainsData)
  if state->IndexerState.chainMetaDirty {
    state
    ->IndexerState.chainMetaThrottler
    ->Throttler.schedule(() => {
      state->schedule
      Promise.resolve()
    })
  }
}

// Above every checkpoint id, to take a table's changes whole.
%%private(let everyCheckpointId: Internal.checkpointId = %raw(`1n << 62n`))

// EXPERIMENT: hands everything the batch left in the tables the entity store
// keeps to it, a rollback's diff included, and empties them: the store answers
// their loads from then on, and the write takes the changes by stage.
let pendBatch = (state: IndexerState.t, ~entityStore: Persistence.entityStore, ~batch: Batch.t) => {
  let updates = []
  state->IndexerState.eachEntityTable((~entityConfig, ~scope, ~table) =>
    if entityStore.keeps(entityConfig) {
      let changes =
        table->InMemoryTable.Entity.snapshotChanges(
          ~committedCheckpointId=state->IndexerState.committedCheckpointIdFor(~scope),
          ~upToCheckpointId=everyCheckpointId,
        )
      table->InMemoryTable.Entity.dropCommittedChanges(
        ~committedCheckpointId=everyCheckpointId,
        ~keepLoadedFromDb=false,
      )
      if changes->Utils.Array.notEmpty {
        updates->Array.push(
          ({entityConfig, scope, changes, shouldSaveHistory: false}: Persistence.updatedEntity),
        )
      }
    }
  )
  switch updates {
  | [] => batch
  | _ =>
    let stage = entityStore.pend(updates)
    {
      ...batch,
      pendingStages: [
        {stage, groups: updates->Array.map(({entityConfig, scope}) => (entityConfig, scope))},
      ],
    }
  }
}

// Queues a processed batch and kicks the cycle. Returns immediately; the write
// happens off the processing path.
let commitBatch = (state: IndexerState.t, ~batch: Batch.t) => {
  switch switch (state->IndexerState.storage).entityStore {
  | Some(entityStore) => state->pendBatch(~entityStore, ~batch)
  | None => batch
  } {
  | batch =>
    state->IndexerState.queueProcessedBatch(~batch)
    state->schedule
  // A change the store refuses fails the batch's write, as it would have when
  // staged for it.
  | exception exn => state->IndexerState.recordWriteFailure(exn)
  }
}

// Drops committed entity and effect entries across all tables. With
// keepLoadedFromDb, entries seeded from a db read are spared.
let dropCommitted = (state: IndexerState.t, ~keepLoadedFromDb) => {
  state->IndexerState.eachEntityTable((~entityConfig as _, ~scope, ~table) =>
    table->InMemoryTable.Entity.dropCommittedChanges(
      ~committedCheckpointId=state->IndexerState.committedCheckpointIdFor(~scope),
      ~keepLoadedFromDb,
    )
  )
  state
  ->IndexerState.effectState
  ->EffectState.forEach(inMemTable =>
    inMemTable->InMemoryStore.dropCommittedEffects(
      ~committedFrontier=state->IndexerState.committedFrontier,
      ~keepLoadedFromDb,
    )
  )
}

// Blocks until the store holds fewer changes than the in-memory objects target,
// freeing committed changes first and awaiting commits as a last resort.
let rec awaitCapacityLoop = async (state: IndexerState.t) => {
  // After a failed write nothing will free capacity, so bail instead of waiting
  // on a commit that won't come (the error already went to onError).
  if !(state->IndexerState.hasFailedWrite) && state->isAtChangesLimit {
    // Drop committed writes first, sparing db-loaded entries (explicitly
    // requested, so likelier to be read again).
    state->dropCommitted(~keepLoadedFromDb=true)

    // Still over: drop the db-loaded entries too.
    if state->isAtChangesLimit {
      state->dropCommitted(~keepLoadedFromDb=false)
    }

    // Still over: what's left is uncommitted. Only wait if a queued batch can
    // free it; otherwise (e.g. a large rollback diff with no batch) waiting
    // would deadlock, so let processing proceed.
    if state->isAtChangesLimit && state->IndexerState.processedBatches->Utils.Array.notEmpty {
      state->schedule
      await state->waitForCommit
      await state->awaitCapacityLoop
    }
  }
}

// Only the over-limit path is a real stall. Timing every call would charge each
// batch the microtask hop of awaiting an already-resolved promise, which reads
// as storage backpressure that isn't there.
let awaitCapacity = async (state: IndexerState.t) => {
  if state->isAtChangesLimit {
    let clock = state->IndexerState.clock
    let timeRef = clock->Clock.readTimeRef
    await state->awaitCapacityLoop
    state->IndexerState.recordStalledOnStorageWrite(~seconds=clock->Clock.secondsSince(timeRef))
  }
}

// Awaits until everything processed is persisted. On a failed write we stop
// draining (onError already surfaced it) rather than throw.
let rec flush = async (state: IndexerState.t) => {
  if !(state->IndexerState.hasFailedWrite) {
    state->schedule
    switch state->IndexerState.writeFiber {
    | Some(fiber) =>
      await fiber
      await state->flush
    | None => ()
    }
  }
}
