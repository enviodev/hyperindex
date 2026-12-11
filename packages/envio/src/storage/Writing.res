// The write loop: drains the processed-batch queue and staged chain metadata to
// storage off the processing path. A peer to the runtime's loops, but
// data-driven: `schedule` kicks a single write fiber whenever
// there's pending work, and processing waits on it through awaitCapacity/flush.
// State mutations go through HostState's domain operations.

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
  ->HostState.processedBatches
  ->Array.forEach(batch => {
    total := total.contents +. batch.totalBatchSize->Int.toFloat
  })
  total.contents
}

// Uncommitted entity/effect changes plus unwritten batch items at which
// processing must wait for the cycle to free capacity.
let isAtChangesLimit = (state: HostState.t) =>
  state->getChangesCount >= state->HostState.inMemoryObjectsTarget

let waitForCommit = (state: HostState.t): promise<unit> =>
  Promise.make((resolve, _) => {
    state->HostState.addCommitWaiter(resolve)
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

// False when the indexer stopped while the database was away. The write is then
// left unwritten and the loop ends as on a failed one, so nothing queued behind
// it lands and nothing claims progress past it.
let writeUntilCommitted = async (state: HostState.t, ~operation, write) =>
  switch await state->ConnectionRetry.retryUntilReachable(~operation, write) {
  | Some() => true
  | None =>
    state->HostState.abandonWrites
    false
  }

// The chains whose frontier the batch moves, with where it moves them.
let movedFrontier = (state: HostState.t, ~writtenFrontier: Frontier.t) => {
  let committed = state->HostState.committedFrontier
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
let hasBatchLanded = async (state: HostState.t, ~moved) => {
  let stored = await (state->HostState.storage).readFrontier()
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

let runOneWrite = async (state: HostState.t) => {
  let storage = state->HostState.storage
  let config = state->HostState.config

  // A delivery is saved under its effect's id, which storage gives once the
  // run starts. Nothing is queued during the rest of the write's set-up, which
  // doesn't await.
  switch state->HostState.deliveries {
  | {state: Starting(started), queued} if queued->Utils.Array.notEmpty => await started
  | _ => ()
  }

  // Snapshot before the await: the batch write reads this later, in-transaction.
  let chainMetaData = state->HostState.takeChainMetaSnapshot

  switch state->HostState.processedBatches {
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
    let batch = state->HostState.drainBatchRun

    let rollback = state->HostState.takeRollback

    // Numbered once, so a retried write carries the same ids.
    let checkpoints = WriteCheckpoints.make(
      ~sequence=config.checkpointSequence,
      ~committedFrontier=state->HostState.committedFrontier,
      ~diffBlocks=rollback->Option.mapOr([], rollback => rollback.diffBlocks),
      ~batch,
    )

    // Saved in the same transaction as the blocks that called them.
    let takenDeliveries = state->HostState.takeDeliveriesFor(~checkpoints)
    let deliveries = state->DeliveryLoop.toSave(takenDeliveries)

    // Entity changes of later blocks stay queued for the next write.
    let upToBlocks = WrittenBlocks.mergeMax(
      state->HostState.writtenBlocks,
      checkpoints->WriteCheckpoints.writtenBlocks,
    )
    let updatedEntities = []
    state->HostState.eachEntityTable((~entityConfig, ~scope, ~table) => {
      let changes =
        table->InMemoryTable.Entity.snapshotChanges(
          ~writtenBlocks=state->HostState.writtenBlocks,
          ~upToBlocks,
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
    let moved = state->movedFrontier(~writtenFrontier=checkpoints->WriteCheckpoints.frontier)
    let mayHaveLanded = ref(false)
    let (isCommitted, ()) = await Promise.all2((
      state->writeUntilCommitted(~operation="batch write", async () =>
        if mayHaveLanded.contents && (await state->hasBatchLanded(~moved)) {
          ()
        } else {
          switch await storage.writeBatch(
            ~batch,
            ~rollback,
            ~checkpoints,
            ~config,
            ~updatedEntities,
            ~registeredAddresses,
            ~updatedEffectsCache,
            ~deliveries,
            ~chainMetaData,
            ~onWrite=(~storage, ~timeSeconds) =>
              state->HostState.recordStorageWrite(~storage, ~timeSeconds),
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
      state->HostState.markCommitted(~checkpoints)
      let {ids, chainIds, blockNumbers} = checkpoints->WriteCheckpoints.batch
      state->HostState.runtime->Runtime.recordWrittenCheckpoints({ids, chainIds, blockNumbers})
      state->DeliveryLoop.onWriteCommitted(
        ~saved=takenDeliveries->Array.mapWithIndex(((queued, _, _), index) => (
          queued,
          deliveries->Array.getUnsafe(index),
        )),
        ~rollback,
      )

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

let hasPendingWrite = (state: HostState.t) =>
  state->HostState.processedBatches->Utils.Array.notEmpty || state->HostState.chainMetaDirty

let runWriteLoop = async (state: HostState.t) => {
  while state->hasPendingWrite && !(state->HostState.hasFailedWrite) {
    try {
      await runOneWrite(state)
      state->HostState.wakeCommitWaiters
    } catch {
    | exn => state->HostState.recordWriteFailure(exn)
    }
  }
  state->HostState.endWriteFiber
  state->HostState.wakeCommitWaiters
}

// Kicks the single write fiber if there's pending work and one isn't running.
// A stopped indexer hands its storage over (a resumed indexer, or a dropped test
// schema), so a throttled metadata write firing after the stop must not start.
let schedule = (state: HostState.t) =>
  if (
    !(state->HostState.isStopped) &&
    state->HostState.writeFiber->Option.isNone &&
    !(state->HostState.hasFailedWrite) &&
    state->hasPendingWrite
  ) {
    state->HostState.beginWriteFiber(runWriteLoop(state))
  }

// Stages chain metadata and throttles a metadata-only write when no batches flow.
let setChainMeta = (state: HostState.t, chainsData: dict<InternalTable.Chains.metaFields>) => {
  state->HostState.stageChainMeta(chainsData)
  if state->HostState.chainMetaDirty {
    state
    ->HostState.chainMetaThrottler
    ->Throttler.schedule(() => {
      state->schedule
      Promise.resolve()
    })
  }
}

// Queues a processed batch and kicks the cycle. Returns immediately; the write
// happens off the processing path.
let commitBatch = (state: HostState.t, ~batch: Batch.t) => {
  state->HostState.queueProcessedBatch(~batch)
  state->schedule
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
// freeing committed changes first and awaiting commits as a last resort.
let rec awaitCapacityLoop = async (state: HostState.t) => {
  // After a failed write nothing will free capacity, so bail instead of waiting
  // on a commit that won't come (the error already went to onError).
  if !(state->HostState.hasFailedWrite) && state->isAtChangesLimit {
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
    if state->isAtChangesLimit && state->HostState.processedBatches->Utils.Array.notEmpty {
      state->schedule
      await state->waitForCommit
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

// Awaits until everything processed is persisted. On a failed write we stop
// draining (onError already surfaced it) rather than throw.
let rec flush = async (state: HostState.t) => {
  if !(state->HostState.hasFailedWrite) {
    state->schedule
    switch state->HostState.writeFiber {
    | Some(fiber) =>
      await fiber
      await state->flush
    | None => ()
    }
  }
}
