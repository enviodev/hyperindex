exception ProcessingError({message: string, exn: exn, logger: Logger.t})

let handlerErrorMessage = (item: Internal.item) =>
  `Unexpected error in the ${switch item {
    | Block(_) => "block"
    | Event(_) => "event"
    | Transaction({name}) => `"${name}" transaction`
    }} handler. Please handle the error to keep the indexer running smoothly.`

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
  ->Array.map(({chainId, progressBlockBefore, progressBlockAfter}) => {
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
      handlers->Array.map(handler => RunScope.Rollback({chainId, handler, rollback}))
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

// Runs at the front that wait for nothing never let the event loop turn, and
// nothing arrives meanwhile: the rows the runs ahead wait for, the next batch's
// items, a commit. It turns after this long.
let maxSecondsWithoutTurn = 0.005

// An event that waited this often is asking for something new every time, such as
// a row by a random id. Its next run is kept whatever it waits for.
let maxRunsThatWait = 10

let eventError = (runtime: HandlerRuntime.t, subject: RunScope.handlerSubject, exn) =>
  switch subject {
  | Item(item) =>
    ProcessingError({
      message: item->handlerErrorMessage,
      exn,
      logger: runtime.params.hostState->HostState.loggerForItem(item),
    })
  | Rollback({chainId}) =>
    ProcessingError({
      message: `Unexpected error in the onRollback handler for chain ${chainId->ChainId.toString}. Please handle the error to keep the indexer running smoothly.`,
      exn,
      logger: (runtime.params.hostState->HostState.getChain(~chainId)).logger,
    })
  }

let keptPromiseMessage = "The handler waits for a promise that another run of a handler made with `context`, and that run is over. Handlers start for many events before their turn, so don't keep such a promise outside the handler, for example in a map at the top of the file: keep the value once it is there, or put what is slow in an effect."

let nextTurn = () => Promise.make((resolve, _) => NodeJs.setImmediate(() => resolve()))

// Runs the handler of each event at the front, one after another, each on what
// the ones before it left. Returns the seconds it spent on runs that weren't kept.
//
// A run that waited isn't kept (HandlerAttempt): it goes on to its end, to find
// out all its event needs, and the event runs again with that at hand. Events
// ahead run meanwhile, where `runsAhead`.
let runFront = async (
  window: RunAhead.t,
  events: array<HandlerAttempt.event>,
  ~loader: RowsLoader.t,
  ~runsAhead,
) => {
  let {runtime} = window
  let {hostState} = runtime.params
  let clock = hostState->HostState.clock
  let count = events->Array.length

  // The loop waits on a run.
  let isRunning = ref(false)
  // When the event loop last turned.
  let turnedAt = ref(clock->Clock.readTimeRef)

  // A run goes from one microtask to the next for as long as it waits for
  // nothing, so an event loop turn that comes meanwhile is it waiting for
  // something, of `context` or of its own.
  let isTurnAsked = ref(false)
  let onTurn = () => {
    isTurnAsked := false
    turnedAt := clock->Clock.readTimeRef
    if runsAhead && isRunning.contents {
      window.isFrontWaiting = true
      window->RunAhead.runSlice
    }
  }

  // A failed read ends the batch, whatever the run waiting on it made of it.
  let throwIfReadFailed = () =>
    switch loader.failure {
    | Some(exn) => throw(exn)
    | None => ()
    }

  let secondsNotKept = ref(0.)
  // When the last run ended: when the next one starts, with nothing waited for
  // between them.
  let clockAt = ref(clock->Clock.readTimeRef)
  for index in 0 to count - 1 {
    let event = events->Array.getUnsafe(index)

    // A handler that tells preload runs apart may count on one being over.
    switch (event.ahead->Null.toOption, event.run->Null.toOption) {
    | (Some(over), Some({hasReadIsPreload: true})) =>
      window.isFrontWaiting = true
      window->RunAhead.askSlice
      await over
      window.isFrontWaiting = false
      let at = clock->Clock.readTimeRef
      secondsNotKept :=
        secondsNotKept.contents +. Clock.secondsBetween(~from=clockAt.contents, ~to=at)
      clockAt := at
      turnedAt := at
    | _ => ()
    }
    window->RunAhead.forget(event)
    window.rows.front = event.position
    event.isAtFront = true
    let stat = switch event.depth {
    | Some({stat}) => stat
    | None => None
    }

    // A run ahead counts as well.
    let runsThatWaited = ref(event.ranTo > 0 ? 1 : 0)
    let isKept = ref(false)
    while !isKept.contents {
      if !isTurnAsked.contents {
        isTurnAsked := true
        NodeJs.setImmediate(onTurn)
      }
      let attempt = HandlerAttempt.make(
        ~event,
        ~kind=Front({loader, rows: window.rows}),
        ~countsAnyway=runsThatWaited.contents >= maxRunsThatWait,
      )
      let run = runtime->HandlerRuntime.makeRun(attempt)
      isRunning := true
      let error = try {
        await RunScope.enter(Handler(run), HandlerRuntime.invoke, runtime, event.subject)
        switch attempt.creations->Null.toOption {
        | Some(creations) =>
          let _ = await creations
          ->Array.map(({row}) => row->HandlerAttempt.onSettled(ignore, ignore))
          ->Promise.all
        | None => ()
        }
        None
      } catch {
      | exn => Some(exn->Utils.prettifyExn)
      }
      run.isResolved = true
      event.hasFinishedRun = true
      isRunning := false
      window.isFrontWaiting = false
      throwIfReadFailed()
      let at = clock->Clock.readTimeRef
      let duration = Clock.secondsBetween(~from=clockAt.contents, ~to=at)
      clockAt := at

      switch (error, event.depth) {
      | (Some(exn), Some(depth)) if exn->PreloadAbort.is && attempt->HandlerAttempt.mayCount =>
        // It came by a promise another run made and that run ended early. Runs of the
        // handler are to end for themselves from now on.
        depth.sharesPromises = true
        if runsThatWaited.contents < maxRunsThatWait {
          attempt.hasWaited = true
          attempt->HandlerAttempt.setAside
        }
      | _ => ()
      }

      if attempt->HandlerAttempt.mayCount {
        switch stat {
        | Some(stat) => stat->HostState.recordHandlerDuration(~duration)
        | None => ()
        }
        switch error {
        | Some(exn) =>
          throw(
            runtime->eventError(
              event.subject,
              exn->PreloadAbort.is ? Utils.Error.make(keptPromiseMessage) : exn,
            ),
          )
        | None => ()
        }
        let chainId = switch event.subject {
        | Item(item) => item->Internal.getItemChainId
        | Rollback({chainId}) => chainId
        }
        attempt->HandlerAttempt.keep(~hostState, ~chainId, ~rows=window.rows)
        stat->Option.forEach(HostState.countHandled)
        isKept := true
      } else {
        attempt->HandlerAttempt.setAside
        attempt->HandlerAttempt.noteNeeds
        secondsNotKept := secondsNotKept.contents +. duration
        stat->Option.forEach(stat => stat->HostState.recordPreload(~duration))
        if attempt.hasWaited {
          runsThatWaited := runsThatWaited.contents + 1
        }
        if loader.frontRead !== None {
          await loader->RowsLoader.frontReadsLanded
          throwIfReadFailed()
        }
      }
    }

    if (
      index < count - 1 &&
        Clock.secondsBetween(~from=turnedAt.contents, ~to=clockAt.contents) >= maxSecondsWithoutTurn
    ) {
      if runsAhead {
        window->RunAhead.frontMoved
      }
      await nextTurn()
      let at = clock->Clock.readTimeRef
      turnedAt := at
      clockAt := at
    }
  }
  secondsNotKept.contents
}

let processEventBatch = async (~batch: Batch.t, ~window: RunAhead.t, ~events, ~loaders) => {
  let {runtime} = window
  let hostState = runtime.params.hostState

  let logger = hostState->HostState.logger

  batch.progressedChainsById->Dict.forEachWithKey((chainAfterBatch, chainId) => {
    logger->Logger.trace(
      "Started processing",
      ~params={"chainId": chainId, "batchSize": chainAfterBatch.batchSize},
    )
  })

  let processed = try {
    // Only between batches: a commit lands at any await of a handler, and
    // freeing then would pull entries from under its loads.
    hostState->InMemoryStore.freeCommittedEffects

    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef

    // The first batch after a rollback reports it before its own handlers run.
    let loader = RowsLoader.make(~hostState, ~stage=BatchRuns)
    switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) =>
      // Chains together, one waiting for nothing of another's.
      let _ = await runtime
      ->rollbackSubjects(rollback)
      ->Array.map(subjects =>
        window->runFront(
          subjects->Array.map(subject => window->RunAhead.makeEvent(~subject, ~depth=None)),
          ~loader,
          ~runsAhead=false,
        )
      )
      ->Promise.all
    | None => ()
    }

    let loader = window->RunAhead.startBatch(events, ~loaders)
    let secondsNotKept = await window->runFront(events, ~loader, ~runsAhead=true)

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

    let handlerDuration = elapsedTimeAfterProcessing -. secondsNotKept
    registerProcessEventBatchMetrics(
      ~logger,
      ~batch,
      ~hostState,
      ~loadDuration=secondsNotKept,
      ~handlerDuration,
    )
    Ok()
  } catch {
  | Persistence.StorageError({message, reason}) =>
    reason->ErrorHandling.make(~msg=message, ~logger)->Error
  | ProcessingError({message, exn, logger}) => exn->ErrorHandling.make(~msg=message, ~logger)->Error
  | exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
  }
  switch processed {
  | Error(_) as error => error
  | Ok() =>
    switch hostState->InMemoryStore.stageBatch(~batch) {
    | staged => Ok(staged)
    | exception (Persistence.StorageError(_) as exn) =>
      exn
      ->ErrorHandling.make(
        ~logger=hostState->HostState.logger,
        ~msg="Failed writing batch to the database",
      )
      ->Error
    | exception exn => exn->ErrorHandling.make(~msg="Failed processing batch", ~logger)->Error
    }
  }
}
