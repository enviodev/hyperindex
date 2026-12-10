exception ProcessingError({message: string, exn: exn, item: Internal.item})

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

let makeHandlerRun = (
  runtime: HandlerRuntime.t,
  ~item,
  ~checkpointId,
  ~mode,
): RunScope.handlerRun => {
  item,
  checkpointId,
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
let runHandlerOrThrow = async (runtime: HandlerRuntime.t, firstRun: RunScope.handlerRun) => {
  let {item, checkpointId} = firstRun
  //Include the load in time before handler
  let clock = runtime.params.hostState->HostState.clock
  let timeBeforeHandler = clock->Clock.readTimeRef
  let scope = RunScope.Handler(runtime->makeHandlerRun(~item, ~checkpointId, ~mode=Final))
  switch await RunScope.enter(scope, invokeHandler, runtime, item) {
  | exception exn =>
    scope->RunScope.resolve
    throw(ProcessingError({message: item->handlerErrorMessage, item, exn}))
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
let enterFirstRun = async (runtime: HandlerRuntime.t, run: RunScope.handlerRun) => {
  let scope = RunScope.Handler(run)
  try await RunScope.enter(scope, invokeHandler, runtime, run.item) catch {
  | _ =>
    switch run.mode {
    | Speculative(speculation) => speculation.mustRunAgain = true
    | Preload | Final => ()
    }
  }
  scope->RunScope.resolve
}

let runFirst = async (runtime: HandlerRuntime.t, ~item, ~checkpointId) => {
  let policy = runtime->HandlerRuntime.speculationPolicyFor(item)
  let mode: RunScope.mode =
    policy->Speculation.Policy.shouldSpeculate ? Speculative(Speculation.make(~policy)) : Preload
  let run = runtime->makeHandlerRun(~item, ~checkpointId, ~mode)
  switch runtime->eventStat(item) {
  | Some(stat) =>
    let timerRef = stat->HostState.startPreloadHandler
    await runtime->enterFirstRun(run)
    let seconds = stat->HostState.endPreloadHandler(timerRef)
    switch mode {
    | Speculative(speculation) => speculation.seconds = seconds
    | Preload | Final => ()
    }
  | None => await runtime->enterFirstRun(run)
  }
  run
}

// Runs every handler of the batch at once, so their loads go out together.
// One run per item with a handler, in batch order.
let firstRunBatch = async (batch: Batch.t, ~runtime) => {
  let runs = []
  let itemIdx = ref(0)

  for checkpointIdx in 0 to batch.checkpointIds->Array.length - 1 {
    let checkpointId = batch.checkpointIds->Array.getUnsafe(checkpointIdx)
    let checkpointItemsCount = batch.checkpointItemsCount->Array.getUnsafe(checkpointIdx)

    for idx in 0 to checkpointItemsCount - 1 {
      let item = batch.items->Array.getUnsafe(itemIdx.contents + idx)
      if item->hasHandler {
        runs->Array.push(runtime->runFirst(~item, ~checkpointId))
      }
    }

    itemIdx := itemIdx.contents + checkpointItemsCount
  }

  await Promise.all(runs)
}

// Puts a kept run's writes in the store, and makes it final, so its context is
// refused from here on like any resolved run's. It is its event's handler run,
// so its time counts as one.
let keep = (run: RunScope.handlerRun, ~speculation: Speculation.t, ~runtime) => {
  let hostState = runtime.HandlerRuntime.params.hostState
  speculation.writes->Array.forEach(({table, scope, change}) =>
    table->InMemoryTable.Entity.setFromHandler(
      ~committedCheckpointId=hostState->HostState.committedCheckpointIdFor(~scope),
      change,
    )
  )
  run.mode = Final
  switch runtime->eventStat(run.item) {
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
    switch run.mode {
    | Speculative(speculation) =>
      if speculation->Speculation.settle {
        run->keep(~speculation, ~runtime)
      } else {
        await runtime->runHandlerOrThrow(run)
      }
    | Preload | Final => await runtime->runHandlerOrThrow(run)
    }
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

    let firstRuns = await batch->firstRunBatch(~runtime)

    let elapsedTimeAfterLoaders = clock->Clock.secondsSince(timeRef)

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
  | ProcessingError({message, exn, item}) =>
    exn
    ->ErrorHandling.make(~msg=message, ~logger=hostState->HostState.loggerForItem(item))
    ->Error
  | exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
  }
}
