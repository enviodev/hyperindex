exception ProcessingError({message: string, exn: exn, logger: Logger.t})

// An event registered only for its contract register has no handler to run.
let hasHandler = (item: Internal.item) =>
  switch item {
  | Block(_) | Transaction(_) => true
  | Event(_) => (item->Internal.castUnsafeEventItem).onEventRegistration.handler !== None
  }

let invokeHandler = (runtime: HandlerRuntime.t, item: Internal.item) => {
  let context = runtime.handlerContext
  let ecosystem = runtime->HandlerRuntime.ecosystem
  switch item {
  | Block({onBlockRegistration: {handler}, blockNumber, ?block}) =>
    handler(Ecosystem.makeOnBlockArgs(~blockNumber, ~block, ~ecosystem, ~context))
  | Transaction({onTransactionRegistration: {handler}, ?transaction}) =>
    handler({transaction: transaction->Option.getUnsafe, context})
  | Event(_) =>
    let handler = (item->Internal.castUnsafeEventItem).onEventRegistration.handler->Option.getUnsafe
    handler({event: item->Ecosystem.getItemEvent(~ecosystem), context})
  }
}

let handlerScope = (
  runtime: HandlerRuntime.t,
  ~item,
  ~checkpointId,
  ~isPreload,
) => RunScope.Handler({
  subject: Item(item),
  checkpointId,
  isPreload,
  isResolved: false,
  isAborted: false,
  chainLogger: runtime->HandlerRuntime.chainLoggerFor(item),
  ecosystem: runtime->HandlerRuntime.ecosystem,
})

let eventStat = (runtime: HandlerRuntime.t, item: Internal.item) =>
  switch item {
  | Event(_) =>
    Some(
      runtime.params.hostState->HostState.handlerStatFor(
        (item->Internal.castUnsafeEventItem).onEventRegistration.eventConfig,
      ),
    )
  | Block(_) | Transaction(_) => None
  }

let handlerErrorMessage = (item: Internal.item) =>
  `Unexpected error in the ${switch item {
    | Block(_) => "block"
    | Event(_) => "event"
    | Transaction({onTransactionRegistration: {name}}) => `"${name}" transaction`
    }} handler. Please handle the error to keep the indexer running smoothly.`

let runHandlerOrThrow = async (item: Internal.item, ~checkpointId, ~runtime: HandlerRuntime.t) =>
  if item->hasHandler {
    //Include the load in time before handler
    let clock = runtime.params.hostState->HostState.clock
    let timeBeforeHandler = clock->Clock.readTimeRef
    let scope = runtime->handlerScope(~item, ~checkpointId, ~isPreload=false)
    switch await RunScope.enter(scope, invokeHandler, runtime, item) {
    | exception exn =>
      scope->RunScope.resolve
      throw(
        ProcessingError({
          message: item->handlerErrorMessage,
          exn,
          logger: runtime.params.hostState->HostState.loggerForItem(item),
        }),
      )
    | () =>
      scope->RunScope.resolve
      switch runtime->eventStat(item) {
      | Some(stat) =>
        stat->HostState.recordHandlerDuration(
          ~duration=clock->Clock.secondsSince(timeBeforeHandler),
        )
      | None => ()
      }
    }
  }

// A preload run's errors are dropped: the run proper reports them. It is still
// timed either way, so one that throws doesn't leave its handler's timing open.
let preload = async (runtime, ~item, ~checkpointId) => {
  let scope = runtime->handlerScope(~item, ~checkpointId, ~isPreload=true)
  switch runtime->eventStat(item) {
  | Some(stat) =>
    let timerRef = stat->HostState.startPreloadHandler
    try await RunScope.enter(scope, invokeHandler, runtime, item) catch {
    | _ => ()
    }
    scope->RunScope.resolve
    stat->HostState.endPreloadHandler(timerRef)
  | None =>
    try await RunScope.enter(scope, invokeHandler, runtime, item) catch {
    | _ => ()
    }
    scope->RunScope.resolve
  }
}

let preloadBatchOrThrow = async (batch: Batch.t, ~runtime) => {
  // On the first run of loaders, we don't care about the result,
  // whether it's an error or a return type.
  // We'll rerun the loader again right before the handler run,
  // to avoid having a stale data returned from the loader.

  let promises = []
  let itemIdx = ref(0)

  for checkpointIdx in 0 to batch.checkpointIds->Array.length - 1 {
    let checkpointId = batch.checkpointIds->Array.getUnsafe(checkpointIdx)
    let checkpointItemsCount = batch.checkpointItemsCount->Array.getUnsafe(checkpointIdx)

    for idx in 0 to checkpointItemsCount - 1 {
      let item = batch.items->Array.getUnsafe(itemIdx.contents + idx)
      if item->hasHandler {
        promises->Array.push(runtime->preload(~item, ~checkpointId))
      }
    }

    itemIdx := itemIdx.contents + checkpointItemsCount
  }

  let _ = await Promise.all(promises)
}

let runBatchHandlersOrThrow = async (batch: Batch.t, ~runtime) => {
  let itemIdx = ref(0)

  for checkpointIdx in 0 to batch.checkpointIds->Array.length - 1 {
    let checkpointId = batch.checkpointIds->Array.getUnsafe(checkpointIdx)
    let checkpointItemsCount = batch.checkpointItemsCount->Array.getUnsafe(checkpointIdx)

    for idx in 0 to checkpointItemsCount - 1 {
      let item = batch.items->Array.getUnsafe(itemIdx.contents + idx)
      await runHandlerOrThrow(item, ~checkpointId, ~runtime)
    }
    itemIdx := itemIdx.contents + checkpointItemsCount
  }
}

// One `indexer.onRollback` call: a handler and a chain the rollback moved.
type rollbackRun = {
  handler: Internal.onRollbackHandler,
  chainId: ChainId.t,
  checkpointId: Internal.checkpointId,
  rollback: Internal.rollback,
}

// A chain gets the ids of its own entities and of every cross-chain one: a
// cross-chain row belongs to no single chain. By chain, chains without a
// handler left out.
let makeRollbackRuns = (
  runtime: HandlerRuntime.t,
  {chains, changedEntityIds: allChangedEntityIds, diffFrontier}: HostState.rollbackForHandlers,
) => {
  let hostState = runtime.params.hostState
  chains
  ->Dict.valuesToArray
  ->Array.filterMap(({chainId, progressBlockBefore, progressBlockAfter}) => {
    let handlers = (hostState->HostState.getChain(~chainId)).onRollbackHandlers
    if handlers->Utils.Array.isEmpty {
      None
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
      // A chain only moves when the rollback floors name it, which gives it a
      // diff checkpoint.
      let checkpointId = diffFrontier->Frontier.find(chainId)->Option.getOrThrow
      Some(handlers->Array.map(handler => {handler, chainId, checkpointId, rollback}))
    }
  })
}

let rollbackScope = (runtime: HandlerRuntime.t, run: rollbackRun, ~isPreload) => RunScope.Handler({
  subject: Rollback({chainId: run.chainId}),
  checkpointId: run.checkpointId,
  isPreload,
  isResolved: false,
  isAborted: false,
  chainLogger: (runtime.params.hostState->HostState.getChain(~chainId=run.chainId)).logger,
  ecosystem: runtime->HandlerRuntime.ecosystem,
})

let invokeRollbackHandler = (runtime: HandlerRuntime.t, run: rollbackRun) =>
  run.handler({rollback: run.rollback, context: runtime.handlerContext})

// Errors dropped, as for an item's preload.
let preloadRollback = async (runtime, run) => {
  let scope = runtime->rollbackScope(run, ~isPreload=true)
  try await RunScope.enter(scope, invokeRollbackHandler, runtime, run) catch {
  | _ => ()
  }
  scope->RunScope.resolve
}

let runRollbackHandlerOrThrow = async (runtime, run) => {
  let scope = runtime->rollbackScope(run, ~isPreload=false)
  switch await RunScope.enter(scope, invokeRollbackHandler, runtime, run) {
  | exception exn =>
    scope->RunScope.resolve
    throw(
      ProcessingError({
        message: `Unexpected error in the onRollback handler for chain ${run.chainId->ChainId.toString}. Please handle the error to keep the indexer running smoothly.`,
        exn,
        logger: (runtime.params.hostState->HostState.getChain(~chainId=run.chainId)).logger,
      }),
    )
  | () => scope->RunScope.resolve
  }
}

// Chains run concurrently; a chain's handlers run in the order they were
// registered.
let runRollbackHandlersOrThrow = async (runtime, runsByChain: array<array<rollbackRun>>) => {
  let _ = await runsByChain
  ->Array.map(async chainRuns => {
    for idx in 0 to chainRuns->Array.length - 1 {
      await runtime->runRollbackHandlerOrThrow(chainRuns->Array.getUnsafe(idx))
    }
  })
  ->Promise.all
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

let processEventBatch = async (~batch: Batch.t, ~runtime: HandlerRuntime.t) => {
  let hostState = runtime.params.hostState

  let logger = hostState->HostState.logger

  batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) => {
    logger->Logger.trace(
      "Started processing",
      ~params={"chainId": chainId, "batchSize": chainAfterBatch.batchSize},
    )
  })

  try {
    // Backpressure: wait while the store holds as many changes as the in-memory
    // objects target allows.
    await hostState->Writing.awaitCapacity

    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef

    // The first batch after a rollback reports it before its own handlers run,
    // and is the one whose write commits the rollback diff.
    let rollbackRuns = switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) => runtime->makeRollbackRuns(rollback)
    | None => []
    }

    if rollbackRuns->Utils.Array.notEmpty || batch.items->Utils.Array.notEmpty {
      let _ = await Promise.all2((
        rollbackRuns->Array.flat->Array.map(run => runtime->preloadRollback(run))->Promise.all,
        batch.items->Utils.Array.notEmpty
          ? batch->preloadBatchOrThrow(~runtime)
          : Promise.resolve(),
      ))
    }

    let elapsedTimeAfterLoaders = clock->Clock.secondsSince(timeRef)

    if rollbackRuns->Utils.Array.notEmpty {
      await runtime->runRollbackHandlersOrThrow(rollbackRuns)
    }

    if batch.items->Utils.Array.notEmpty {
      await batch->runBatchHandlersOrThrow(~runtime)
    }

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

    hostState->Writing.commitBatch(~batch)

    let loaderDuration = elapsedTimeAfterLoaders
    let handlerDuration = elapsedTimeAfterProcessing -. loaderDuration
    registerProcessEventBatchMetrics(
      ~logger,
      ~batch,
      ~hostState,
      ~loadDuration=loaderDuration,
      ~handlerDuration,
    )
    Ok()
  } catch {
  | Persistence.StorageError({message, reason}) =>
    reason->ErrorHandling.make(~msg=message, ~logger)->Error
  | ProcessingError({message, exn, logger}) => exn->ErrorHandling.make(~msg=message, ~logger)->Error
  | exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
  }
}
