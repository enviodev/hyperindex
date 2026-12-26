// One `indexer.onRollback` call per handler of each chain the rollback moved, in
// the order they were registered. A chain gets the ids of its own entities
// and of every cross-chain one: a cross-chain row belongs to no single chain.
let rollbackSubjects = (
  runtime: HandlerRuntime.t,
  {chains, changedEntityIds: allChangedEntityIds}: HostState.rollbackForHandlers,
) => {
  let hostState = runtime.params.hostState
  chains
  ->Dict.valuesToArray
  ->Array.flatMap(({chainId, progressBlockBefore, progressBlockAfter}) => {
    let handlers = (hostState->HostState.getChain(~chainId)).onRollbackHandlers
    if handlers->Utils.Array.isEmpty {
      []
    } else {
      let changedEntityIds = Dict.make()
      runtime.params.config.userEntities->Array.forEach(entityConfig =>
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

let registerProcessEventBatchMetrics = (
  ~logger,
  ~batch: Batch.t,
  ~hostState,
  ~loadDuration,
  ~handlerDuration,
) => {
  batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) => {
    logger->Logger.trace(
      "Finished processing",
      ~params={
        "chainId": chainId,
        "batchSize": chainAfterBatch.batchSize,
        "progress": chainAfterBatch.progressBlockNumber,
      },
    )
  })

  hostState->HostState.recordBatchDurations(~loadDuration, ~handlerDuration)
}

let processEventBatch = async (~batch: Batch.t, ~loop: RunLoop.t, ~events) => {
  let {runtime} = loop
  let hostState = runtime.params.hostState
  let logger = hostState->HostState.logger

  batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) => {
    logger->Logger.trace(
      "Started processing",
      ~params={"chainId": chainId, "batchSize": chainAfterBatch.batchSize},
    )
  })

  try {
    // Only between batches: a commit lands at any await of a handler, and
    // freeing then would pull entries from under its loads.
    hostState->InMemoryStore.freeCommittedEffects

    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef

    // The first batch after a rollback reports it before its own handlers run.
    let rollbackEvents = switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) =>
      runtime
      ->rollbackSubjects(rollback)
      ->Array.map(subject => loop->RunLoop.makeEvent(subject))
    | None => []
    }
    let secondsWaited = await loop->RunLoop.runBatch(rollbackEvents->Array.concat(events))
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

    registerProcessEventBatchMetrics(
      ~logger,
      ~batch,
      ~hostState,
      ~loadDuration=secondsWaited,
      ~handlerDuration=elapsedTimeAfterProcessing -. secondsWaited,
    )
    switch hostState->InMemoryStore.stageBatch(~batch) {
    | staged => Ok(staged)
    | exception (Persistence.StorageError(_) as exn) =>
      exn->ErrorHandling.make(~logger, ~msg="Failed writing batch to the database")->Error
    }
  } catch {
  | Persistence.StorageError({message, reason}) =>
    reason->ErrorHandling.make(~msg=message, ~logger)->Error
  | RunLoop.HandlerError({message, exn, logger}) =>
    exn->ErrorHandling.make(~msg=message, ~logger)->Error
  | exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
  }
}
