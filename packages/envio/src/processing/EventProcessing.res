// One `indexer.onRollback` call per handler of each chain the rollback moved, in
// the order they were registered. A chain gets the ids of its own entities
// and of every cross-chain one: a cross-chain row belongs to no single chain.
let rollbackSubjects = (
  runtime: HandlerRuntime.t,
  {chains, changedEntityIds: allChangedEntityIds}: HostState.rollbackForHandlers,
) => {
  let hostState = runtime.hostState
  chains
  ->Dict.valuesToArray
  ->Array.flatMap(({chainId, progressBlockBefore, progressBlockAfter}) => {
    let handlers = (hostState->HostState.getChain(~chainId)).onRollbackHandlers
    if handlers->Utils.Array.isEmpty {
      []
    } else {
      let changedEntityIds = Dict.make()
      (runtime.hostState->HostState.config).userEntities->Array.forEach(entityConfig =>
        changedEntityIds->Dict.set(entityConfig.name, [])
      )
      allChangedEntityIds->Array.forEach(({entityName, entityId, scope}) =>
        switch scope {
        | Chain(rowChainId) if rowChainId !== chainId => ()
        | Chain(_) | CrossChain =>
          changedEntityIds->Dict.getUnsafe(entityName)->Array.push(entityId)->ignore
        }
      )
      let rollback: Internal.rollback = {
        progressBlockBefore: {number: progressBlockBefore},
        progressBlockAfter: {number: progressBlockAfter},
        changedEntityIds,
      }
      handlers->Array.map(handler => HandlerRun.Rollback({chainId, handler, rollback}))
    }
  })
}

// The events of a rollback to report, before those of the batch.
let takeRollbackSubjects = (runtime: HandlerRuntime.t) =>
  switch runtime.hostState->HostState.takeRollbackForHandlers {
  | Some(rollback) => runtime->rollbackSubjects(rollback)
  | None => []
  }

// Stages what the batch's handlers left to write but for entity rows, which Rust has.
let stageBatch = (state: HostState.t, ~batch: Batch.t): Runtime.staged => {
  let config = state->HostState.config
  // A log `event_id` can't hold is warned about when its batch is processed.
  let rawEvents = if config.enableRawEvents {
    batch.items
    ->RawEvent.eventItemsOnePerLog(~keep=RawEvent.logIndexFitsEventId)
    ->Array.map(item => config.ecosystem.toRawEvent(item->Internal.castUnsafeEventItem))
  } else {
    []
  }
  let staged = (state->HostState.stageBatch)(
    ~rawEvents,
    ~deliveries=state->HostState.stageDeliveries(~batch),
    ~effectCaches=state->EffectCache.takeUnstagedEffects,
  )
  state->HostState.onStaged->Option.forEach(onStaged => onStaged(batch))
  staged
}

// `run` handles the events of the batch, and tells for how many seconds there was nothing to
// do but wait.
let processEventBatch = async (~batch: Batch.t, ~hostState: HostState.t, ~run) => {
  let logger = hostState->HostState.logger

  batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) => {
    logger->Logger.trace(
      "Started processing",
      ~params={"chainId": chainId, "batchSize": chainAfterBatch.batchSize},
    )
  })

  try {
    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef

    let secondsWaited = await run()
    let elapsedTimeAfterProcessing = clock->Clock.secondsSince(timeRef)

    if (hostState->HostState.config).enableRawEvents {
      batch.items
      ->RawEvent.eventItemsOnePerLog(~keep=eventItem => !RawEvent.logIndexFitsEventId(eventItem))
      ->Array.forEach(item =>
        hostState
        ->HostState.loggerForItem(item)
        ->Logger.warn(
          `Not storing a raw event for a log whose index is above ${RawEvent.maxLogIndex->Int.toString}, the most raw_events' event_id holds`,
        )
      )
    }

    batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) =>
      logger->Logger.trace(
        "Finished processing",
        ~params={
          "chainId": chainId,
          "batchSize": chainAfterBatch.batchSize,
          "progress": chainAfterBatch.progressBlockNumber,
        },
      )
    )
    hostState->HostState.recordBatchDurations(
      ~loadDuration=secondsWaited,
      ~handlerDuration=elapsedTimeAfterProcessing -. secondsWaited,
    )
    switch hostState->stageBatch(~batch) {
    | staged => Ok(staged)
    | exception (Persistence.StorageError(_) as exn) => throw(RunLog.RefusedRows(exn))
    }
  } catch {
  | RunLog.RefusedRows(exn) =>
    exn->ErrorHandling.make(~logger, ~msg="Failed writing batch to the database")->Error
  | Persistence.StorageError({message, reason}) =>
    reason->ErrorHandling.make(~msg=message, ~logger)->Error
  | EventsToRun.HandlerError({message, exn, logger}) =>
    exn->ErrorHandling.make(~msg=message, ~logger)->Error
  | exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
  }
}
