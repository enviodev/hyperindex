exception ProcessingError({message: string, exn: exn, logger: Logger.t})

// An event registered only for its contract register has no handler to run.
let hasHandler = (item: Internal.item) =>
  switch item {
  | Block(_) | Transaction(_) => true
  | Event(_) => (item->Internal.castUnsafeEventItem).handler !== None
  }

let invokeHandler = (runtime: HandlerRuntime.t, item: Internal.item) => {
  let context = runtime.handlerContext
  let ecosystem = runtime->HandlerRuntime.ecosystem
  switch item {
  | Block({handler, blockNumber, ?block}) =>
    handler(Ecosystem.makeOnBlockArgs(~blockNumber, ~block, ~ecosystem, ~context))
  | Transaction({handler, ?transaction}) =>
    handler({transaction: transaction->Option.getUnsafe, context})
  | Event(_) =>
    let handler = (item->Internal.castUnsafeEventItem).handler->Option.getUnsafe
    handler({event: item->Ecosystem.getItemEvent(~ecosystem), context})
  }
}

let handlerErrorMessage = (item: Internal.item) =>
  `Unexpected error in the ${switch item {
    | Block(_) => "block"
    | Event(_) => "event"
    | Transaction({name}) => `"${name}" transaction`
    }} handler. Please handle the error to keep the indexer running smoothly.`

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

let invokeRollbackHandler = (runtime: HandlerRuntime.t, run: rollbackRun) =>
  run.handler({rollback: run.rollback, context: runtime.handlerContext})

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

// One event of the batch and the run it has, in the order the batch keeps
// them: the onRollback runs first, then every item with a handler.
type entry = {
  subject: RunScope.handlerSubject,
  // None for an onRollback, which is always started ahead.
  profile: option<HandlerProfile.t>,
  // What an onRollback runs.
  rollbackRun: option<rollbackRun>,
  // Its latest run, and what it failed with if it did.
  mutable run: Null.t<RunScope.handlerRun>,
  mutable error: option<exn>,
  // Settled once the run started ahead of its order is over.
  mutable pending: Null.t<promise<unit>>,
}

let invoke = (runtime: HandlerRuntime.t, {subject, rollbackRun}: entry) =>
  switch (subject, rollbackRun) {
  | (Item(item), _) => runtime->invokeHandler(item)
  | (Rollback(_), Some(rollbackRun)) => runtime->invokeRollbackHandler(rollbackRun)
  | (Rollback(_), None) => Promise.resolve()
  }

// Events started ahead when a run in order stalls, doubled when another
// stalls soon after them.
let minAhead = 16

// How many of a batch's events have their rows brought at a time: what
// storage has to read of one part is read while the parts before it run. The
// first is small, for the batch to start soon, and each next one twice the
// last.
let minPartSize = 250
let maxPartSize = 4000

let partEnds = count => {
  let ends = []
  let size = ref(minPartSize)
  let end = ref(0)
  while end.contents < count {
    end := Math.Int.min(count, end.contents + size.contents)
    ends->Array.push(end.contents)->ignore
    size := Math.Int.min(maxPartSize, size.contents * 2)
  }
  ends
}

let entryError = (runtime: HandlerRuntime.t, entry, exn) =>
  switch entry.subject {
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

// Runs the batch's handlers and keeps one run of each event, in order.
//
// The rows the handlers are known to read are brought first (LearnedReads).
// Then every event runs in order, on what the ones before it left, except
// those of handlers known to wait: these are started ahead, all at once
// (HandlerProfile).
let runHandlers = async (
  runtime: HandlerRuntime.t,
  entries: array<entry>,
  ~loader: RowsLoader.t,
) => {
  let {hostState} = runtime.params
  let clock = hostState->HostState.clock
  let ecosystem = runtime->HandlerRuntime.ecosystem
  let count = entries->Array.length
  // How many runs are kept, which is also the entry the loop below is at.
  let kept = ref(0)
  // Some run was started ahead, so rows keep who wrote them last.
  let isTracked = ref(false)
  // The loop waits on a run in order.
  let isRunningInOrder = ref(false)

  let rows: HandlerAttempt.rows = {
    bring: (attempt, miss) => {
      switch (entries->Array.getUnsafe(attempt.position)).profile {
      | None => ()
      | Some(profile) =>
        switch miss {
        | ByFilter(_) if !attempt.isInOrder => profile->HandlerProfile.noteWait
        | _ => ()
        }
        switch (entries->Array.getUnsafe(attempt.position)).subject {
        | Item(Event(_) as item) =>
          profile.reads->LearnedReads.learn(
            ~event=item->Ecosystem.getItemEvent(~ecosystem),
            ~miss,
            ~hostState,
            ~chainId=item->Internal.getItemChainId,
          )
        | _ => ()
        }
      }
      loader->RowsLoader.bring(attempt, miss)
    },
    filterPending: (~table, ~filterKey) => loader->RowsLoader.filterPending(~table, ~filterKey),
    noteWait: attempt =>
      if !attempt.isInOrder {
        switch (entries->Array.getUnsafe(attempt.position)).profile {
        | Some(profile) => profile->HandlerProfile.noteWait
        | None => ()
        }
      },
  }

  // Runs user code once. The promise never rejects: the entry keeps the
  // error.
  let start = (entry, ~position, ~isInOrder) => {
    // The first run of an event, unless it goes in order and could not be
    // kept.
    let isPreload =
      entry.run === Null.null &&
        !(
          isInOrder &&
          switch entry.profile {
          | Some({readsIsPreload}) => readsIsPreload
          | None => false
          }
        )
    let run: RunScope.handlerRun = {
      subject: entry.subject,
      attempt: HandlerAttempt.make(
        ~position,
        ~isInOrder,
        ~startedAt=kept.contents,
        ~isPreload,
        ~rows,
      ),
      isResolved: false,
      chainLogger: switch entry.subject {
      | Item(item) => runtime->HandlerRuntime.chainLoggerFor(item)
      | Rollback({chainId}) => (hostState->HostState.getChain(~chainId)).logger
      },
      ecosystem,
    }
    entry.run = run->Null.make
    entry.error = None
    (run, RunScope.enter(Handler(run), invoke, runtime, entry))
  }

  let startAhead = async (entry, ~position) => {
    isTracked := true
    let stat = entry.profile->Option.flatMap(profile => profile.stat)
    let timerRef = stat->Option.map(HostState.startPreloadHandler)
    let run = ref(None)
    try {
      let (started, running) = entry->start(~position, ~isInOrder=false)
      run := Some(started)
      await running
    } catch {
    | exn => entry.error = Some(exn->Utils.prettifyExn)
    }
    switch entry.run->Null.toOption {
    | Some(run) => run.isResolved = true
    | None => ()
    }
    switch (stat, timerRef) {
    | (Some(stat), Some(timerRef)) => stat->HostState.endPreloadHandler(timerRef)
    | _ => ()
    }
  }
  let launchAhead = position => {
    let entry = entries->Array.getUnsafe(position)
    entry.pending = entry->startAhead(~position)->Null.make
  }

  // A run in order goes from one microtask to the next for as long as it waits
  // for nothing, so an event loop turn that comes meanwhile is it waiting for
  // something: storage, an effect, a request of its own. The events after it
  // are likely to wait for the same, so the next ones of its handler start
  // now.
  let isWatching = ref(false)
  let stalledAt = ref(None)
  let ahead = ref(minAhead)
  // The last event a stall started ahead.
  let lastAhead = ref(-1)
  let onTurn = () => {
    isWatching := false
    if isRunningInOrder.contents {
      stalledAt := Some(clock->Clock.readTimeRef)
      let {profile: stalled, run} = entries->Array.getUnsafe(kept.contents)
      switch run->Null.toOption {
      | Some({attempt}) => attempt->HandlerAttempt.printLines
      | None => ()
      }
      switch stalled {
      | Some(_) =>
        ahead := if (
            lastAhead.contents >= 0 && kept.contents - lastAhead.contents <= ahead.contents
          ) {
            ahead.contents * 2
          } else {
            minAhead
          }
        let left = ref(ahead.contents)
        let position = ref(kept.contents + 1)
        while left.contents > 0 && position.contents < count {
          let entry = entries->Array.getUnsafe(position.contents)
          if entry.profile === stalled && entry.run === Null.null {
            launchAhead(position.contents)
            lastAhead := position.contents
            left := left.contents - 1
          }
          position := position.contents + 1
        }
      | None => ()
      }
    }
  }

  // Brings what the recipes name, a stage at a time, for the events that run
  // in order, and starts the others.
  let prepare = async (~from, ~until) => {
    let inOrder = []
    let stages = ref(0)
    for position in from to until - 1 {
      switch entries->Array.getUnsafe(position) {
      | {subject: Item(Event(_) as item), profile: Some({runsAhead: false, reads})} =>
        if reads.stages > 0 {
          stages := Math.Int.max(stages.contents, reads.stages)
          inOrder
          ->Array.push((
            reads,
            item->Ecosystem.getItemEvent(~ecosystem),
            item->Internal.getItemChainId,
            [],
          ))
          ->ignore
        }
      | {profile: Some({runsAhead: false})} => ()
      | _ => launchAhead(position)
      }
    }
    for stage in 0 to stages.contents - 1 {
      let misses = []
      inOrder->Array.forEach(((reads, event, chainId, ids)) =>
        reads->LearnedReads.predict(~stage, ~ids, ~event, ~hostState, ~chainId, ~misses)
      )
      if misses->Utils.Array.notEmpty {
        switch loader->RowsLoader.bringAhead(misses)->Null.toOption {
        | Some(pending) => await pending
        | None => ()
        }
      }
    }
  }

  // Settles with the read that failed, if one did: a later part's may fail
  // once nothing waits on it any more.
  let parts = partEnds(count)
  let prepared = parts->Array.mapWithIndex((until, part) =>
    prepare(~from=part === 0 ? 0 : parts->Array.getUnsafe(part - 1), ~until)
    ->Promise.thenResolve(() => None)
    ->Promise.catch(exn => Promise.resolve(Some(exn)))
  )

  // A failed read ends the batch, whatever the runs waiting on it made of it.
  let throwIfReadFailed = () =>
    switch loader.failure {
    | Some(exn) => throw(exn)
    | None => ()
    }

  let part = ref(0)
  // When the last run in order ended: when the next one starts, with nothing
  // waited for between them.
  let clockAt = ref(None)
  while kept.contents < count {
    let position = kept.contents
    if position === (part.contents === 0 ? 0 : parts->Array.getUnsafe(part.contents - 1)) {
      switch await prepared->Array.getUnsafe(part.contents) {
      | Some(exn) => throw(exn)
      | None => ()
      }
      part := part.contents + 1
      clockAt := None
    }
    let entry = entries->Array.getUnsafe(position)
    switch entry.pending->Null.toOption {
    | Some(pending) =>
      entry.pending = Null.null
      await pending
      throwIfReadFailed()
      clockAt := None
    | None => ()
    }

    let isKept = ref(false)
    while !isKept.contents {
      switch entry.run->Null.toOption {
      // An error counts only from a run in order: one ahead may owe it to what
      // it was ahead of.
      | Some({attempt})
        if attempt->HandlerAttempt.isValid && (attempt.isInOrder || entry.error->Option.isNone) =>
        switch entry.error {
        | Some(exn) =>
          attempt->HandlerAttempt.printLines
          throw(runtime->entryError(entry, exn))
        | None => ()
        }
        attempt->HandlerAttempt.keep(~kept=position, ~isTracked=isTracked.contents)
        isKept := true
      | last =>
        switch last {
        | Some({attempt}) =>
          attempt.isAbandoned = true
          switch entry.profile {
          | Some(profile) if attempt.readIsPreload => profile.readsIsPreload = true
          | _ => ()
          }
        | None => ()
        }
        let startedAt = switch clockAt.contents {
        | Some(at) => at
        | None => clock->Clock.readTimeRef
        }
        if !isWatching.contents {
          isWatching := true
          RowsLoader.setImmediate(onTurn)
        }
        isRunningInOrder := true
        switch entry->start(~position, ~isInOrder=true) {
        | (run, running) =>
          try {
            await running
          } catch {
          | exn => entry.error = Some(exn->Utils.prettifyExn)
          }
          run.isResolved = true
        | exception exn =>
          entry.error = Some(exn->Utils.prettifyExn)
          switch entry.run->Null.toOption {
          | Some(run) => run.isResolved = true
          | None => ()
          }
        }
        isRunningInOrder := false
        throwIfReadFailed()
        let endedAt = clock->Clock.readTimeRef
        clockAt := Some(endedAt)
        switch entry.profile {
        | Some(profile) =>
          let duration = Clock.secondsBetween(~from=startedAt, ~to=endedAt)
          profile.inOrderSeconds = profile.inOrderSeconds +. duration
          switch stalledAt.contents {
          | Some(at) =>
            stalledAt := None
            profile.stalledSeconds =
              profile.stalledSeconds +. Clock.secondsBetween(~from=at, ~to=endedAt)
          | None => ()
          }
          profile.stat->Option.forEach(stat => stat->HostState.recordHandlerDuration(~duration))
        | None => ()
        }
      }
    }
    kept := position + 1
  }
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

  let processed = try {
    // Only between batches: a commit lands at any await of a handler, and
    // freeing then would pull entries from under its loads.
    hostState->InMemoryStore.freeCommittedEffects

    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef

    runtime.batch = runtime.batch + 1
    // The first batch after a rollback reports it before its own handlers run,
    // and is the one that stages the rows the rollback restored.
    let entries = switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) =>
      runtime
      ->makeRollbackRuns(rollback)
      ->Array.flat
      ->Array.map(rollbackRun => {
        subject: Rollback({chainId: rollbackRun.chainId}),
        profile: None,
        rollbackRun: Some(rollbackRun),
        run: Null.null,
        error: None,
        pending: Null.null,
      })
    | None => []
    }
    batch.items->Array.forEach(item =>
      if item->hasHandler {
        entries
        ->Array.push({
          subject: Item(item),
          profile: Some(runtime->HandlerRuntime.profileOf(item)),
          rollbackRun: None,
          run: Null.null,
          error: None,
          pending: Null.null,
        })
        ->ignore
      }
    )

    let loader = RowsLoader.make(~hostState)
    await runtime->runHandlers(entries, ~loader)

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

    let loaderDuration = loader.seconds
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
