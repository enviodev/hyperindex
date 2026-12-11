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

let makeHandlerRun = (runtime: HandlerRuntime.t, ~item, ~mode): RunScope.handlerRun => {
  subject: Item(item),
  mode,
  isResolved: false,
  isAborted: false,
  chainLogger: runtime->HandlerRuntime.chainLoggerFor(item),
  ecosystem: runtime->HandlerRuntime.ecosystem,
}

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

// The event's final run, for an event whose first run wasn't kept.
let runHandlerOrThrow = async (runtime: HandlerRuntime.t, item: Internal.item) => {
  //Include the load in time before handler
  let clock = runtime.params.hostState->HostState.clock
  let timeBeforeHandler = clock->Clock.readTimeRef
  let scope = RunScope.Handler(runtime->makeHandlerRun(~item, ~mode=Final))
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
      stat->HostState.recordHandlerDuration(~duration=clock->Clock.secondsSince(timeBeforeHandler))
    | None => ()
    }
  }
}

// A first run's error isn't reported: the event runs again, and its final run
// reports it if it still throws.
let runFirst = async (runtime: HandlerRuntime.t, item) => {
  let policy = runtime->HandlerRuntime.speculationPolicyFor(item)
  let mode: RunScope.mode =
    policy->Speculation.Policy.shouldSpeculate ? Speculative(Speculation.make(~policy)) : Preload
  let run = runtime->makeHandlerRun(~item, ~mode)
  let scope = RunScope.Handler(run)
  let stat = runtime->eventStat(item)
  let timerRef = stat->Option.map(HostState.startPreloadHandler)
  try await RunScope.enter(scope, invokeHandler, runtime, item) catch {
  | _ =>
    switch mode {
    | Speculative(speculation) => speculation.mustRunAgain = true
    | Preload | Final => ()
    }
  }
  scope->RunScope.resolve
  switch (stat, timerRef) {
  | (Some(stat), Some(timerRef)) =>
    let seconds = stat->HostState.endPreloadHandler(timerRef)
    switch mode {
    | Speculative(speculation) => speculation.seconds = seconds
    | Preload | Final => ()
    }
  | _ => ()
  }
  run
}

// Runs every handler of the batch at once, so their loads go out together.
// One run per item with a handler, in batch order.
let firstRunBatch = async (batch: Batch.t, ~runtime) => {
  let runs = []
  batch.items->Array.forEach(item =>
    if item->hasHandler {
      runs->Array.push(runtime->runFirst(item))
    }
  )
  await Promise.all(runs)
}

// Puts a kept run's writes in the store, and makes it final, so its context is
// refused from here on like any resolved run's. It is its event's handler run,
// so its time counts as one.
let keep = (run: RunScope.handlerRun, ~item, ~speculation: Speculation.t, ~runtime) => {
  let hostState = runtime.HandlerRuntime.params.hostState
  let writtenBlocks = hostState->HostState.writtenBlocks
  speculation.writes->Array.forEach(({table, change}) =>
    table->InMemoryTable.Entity.setFromHandler(~writtenBlocks, change)
  )
  switch (hostState->HostState.effectCallRecorder, speculation.effectCalls) {
  | (Some(record), Some(calls)) =>
    let chainId = item->Internal.getItemChainId
    let blockNumber = item->Internal.getItemBlockNumber
    calls->Array.forEach(({effectName, call}) => record(~effectName, ~chainId, ~blockNumber, call))
  | _ => ()
  }
  run.mode = Final
  switch runtime->eventStat(item) {
  | Some(stat) => stat->HostState.recordHandlerDuration(~duration=speculation.seconds)
  | None => ()
  }
}

// In event order, keeps each speculative first run that is still valid and
// runs every other event again, against the writes of every event before it.
let runBatchHandlersOrThrow = async (
  firstRuns: array<RunScope.handlerRun>,
  ~runtime: HandlerRuntime.t,
) =>
  for idx in 0 to firstRuns->Array.length - 1 {
    let run = firstRuns->Array.getUnsafe(idx)
    switch (run.subject, run.mode) {
    | (Item(item), Speculative(speculation)) =>
      if speculation->Speculation.settle {
        run->keep(~item, ~speculation, ~runtime)
      } else {
        await runtime->runHandlerOrThrow(item)
      }
    | (Item(item), Preload | Final) => await runtime->runHandlerOrThrow(item)
    // A batch's first runs are its items'; onRollback runs separately.
    | (Rollback(_), _) => ()
    }
  }

// One `indexer.onRollback` call: a handler and a chain the rollback moved.
type rollbackRun = {
  handler: Internal.onRollbackHandler,
  chainId: ChainId.t,
  rollback: Internal.rollback,
}

// A chain gets the ids of its own entities and of every cross-chain one: a
// cross-chain row belongs to no single chain. By chain, chains without a
// handler left out.
let makeRollbackRuns = (
  runtime: HandlerRuntime.t,
  {chains, changedEntityIds: allChangedEntityIds}: HostState.rollbackForHandlers,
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
      Some(handlers->Array.map(handler => {handler, chainId, rollback}))
    }
  })
}

// onRollback only reads, so its first run never needs keeping.
let rollbackScope = (runtime: HandlerRuntime.t, run: rollbackRun, ~mode) => RunScope.Handler({
  subject: Rollback({chainId: run.chainId}),
  mode,
  isResolved: false,
  isAborted: false,
  chainLogger: (runtime.params.hostState->HostState.getChain(~chainId=run.chainId)).logger,
  ecosystem: runtime->HandlerRuntime.ecosystem,
})

let invokeRollbackHandler = (runtime: HandlerRuntime.t, run: rollbackRun) =>
  run.handler({rollback: run.rollback, context: runtime.handlerContext})

// Errors dropped, as for an item's preload.
let preloadRollback = async (runtime, run) => {
  let scope = runtime->rollbackScope(run, ~mode=Preload)
  try await RunScope.enter(scope, invokeRollbackHandler, runtime, run) catch {
  | _ => ()
  }
  scope->RunScope.resolve
}

let runRollbackHandlerOrThrow = async (runtime, run) => {
  let scope = runtime->rollbackScope(run, ~mode=Final)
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

    let (_, firstRuns) = await Promise.all2((
      rollbackRuns->Array.flat->Array.map(run => runtime->preloadRollback(run))->Promise.all,
      batch->firstRunBatch(~runtime),
    ))

    let elapsedTimeAfterLoaders = clock->Clock.secondsSince(timeRef)

    if rollbackRuns->Utils.Array.notEmpty {
      await runtime->runRollbackHandlersOrThrow(rollbackRuns)
    }

    await firstRuns->runBatchHandlersOrThrow(~runtime)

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
