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

// What a handler is to run for, and the run it has.
type entry = {
  subject: RunScope.handlerSubject,
  // The batch's item it is for, None for an onRollback.
  item: option<int>,
  profile: HandlerProfile.t,
  mutable runs: int,
  // Its latest run, and what it failed with if it did.
  mutable run: Null.t<RunScope.handlerRun>,
  mutable error: option<exn>,
  // Settled once the run started ahead of its order is over.
  mutable pending: Null.t<promise<unit>>,
}

let makeEntry = (subject, ~item=?, ~profile): entry => {
  subject,
  item,
  profile,
  runs: 0,
  run: Null.null,
  error: None,
  pending: Null.null,
}

let invoke = (runtime: HandlerRuntime.t, subject: RunScope.handlerSubject) =>
  switch subject {
  | Item(item) => runtime->invokeHandler(item)
  | Rollback({handler, rollback}) => handler({rollback, context: runtime.handlerContext})
  }

// Events started ahead when a run in order stalls, doubled when another
// stalls soon after them.
let minAhead = 16

// How often an event runs again since what it waited for decided the order it
// did things in. Each run has more at hand, so one is mostly enough: more only
// where the first read what an earlier event then changed.
let maxRepeats = 3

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

// Runs a handler for each entry and keeps one run of each, in order. Returns
// the seconds it spent on runs ahead of their order.
//
// Every event runs in order, on what the ones before it left, except those of
// handlers known to wait: these are started ahead, all at once (HandlerProfile).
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
      switch miss {
      | ByFilter(_) if !attempt.isInOrder =>
        (entries->Array.getUnsafe(attempt.position)).profile->HandlerProfile.noteWait
      | _ => ()
      }
      loader->RowsLoader.bring(attempt, miss)
    },
    filterPending: (attempt, ~table, ~filterKey) =>
      loader->RowsLoader.filterPending(attempt, ~table, ~filterKey),
    noteWait: attempt =>
      if !attempt.isInOrder {
        (entries->Array.getUnsafe(attempt.position)).profile->HandlerProfile.noteWait
      },
  }

  // Runs user code once. The entry keeps what it failed with.
  let runOnce = async (entry, ~position, ~isInOrder) => {
    // The first run of an event, unless it goes in order and could not be
    // kept.
    let last = entry.run->Null.toOption
    let isPreload = last->Option.isNone && !(isInOrder && entry.profile.readsIsPreload)
    let run: RunScope.handlerRun = {
      subject: entry.subject,
      attempt: HandlerAttempt.make(
        ~position,
        ~item=entry.item,
        ~isInOrder,
        // An onRollback stores nothing the order could change.
        ~mayRepeat=entry.runs < maxRepeats && entry.item !== None,
        ~callsMissedBefore=switch last {
        | Some({attempt}) if attempt.isInOrder => attempt.missedCalls
        | _ => Null.null
        },
        ~startedAt=kept.contents,
        ~isPreload,
        ~linesToSkip=switch last {
        | Some({attempt}) => attempt.printedLines
        | None => 0
        },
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
    entry.runs = entry.runs + 1
    entry.error = None
    try await RunScope.enter(Handler(run), invoke, runtime, entry.subject) catch {
    | exn => entry.error = Some(exn->Utils.prettifyExn)
    }
    run.isResolved = true
  }

  let startAhead = async (entry, ~position) => {
    isTracked := true
    let {stat} = entry.profile
    let timerRef = stat->Option.map(HostState.startPreloadHandler)
    await entry->runOnce(~position, ~isInOrder=false)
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
      | Some({attempt}) => attempt->HandlerAttempt.printLinesSoFar
      | None => ()
      }
      ahead := if lastAhead.contents >= 0 && kept.contents - lastAhead.contents <= ahead.contents {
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
    }
  }

  // Seconds spent on runs ahead of their order: starting those of handlers
  // known to wait, and waiting for one whose turn came.
  let aheadSeconds = ref(0.)
  let startedAheadAt = clock->Clock.readTimeRef
  entries->Array.forEachWithIndex(({profile}, position) =>
    if profile.runsAhead {
      launchAhead(position)
    }
  )
  aheadSeconds := clock->Clock.secondsSince(startedAheadAt)

  // A failed read ends the batch, whatever the runs waiting on it made of it.
  let throwIfReadFailed = () =>
    switch loader.failure {
    | Some(exn) => throw(exn)
    | None => ()
    }

  // When the last run in order ended: when the next one starts, with nothing
  // waited for between them.
  let clockAt = ref(None)
  while kept.contents < count {
    let position = kept.contents
    let entry = entries->Array.getUnsafe(position)
    switch entry.pending->Null.toOption {
    | Some(pending) =>
      entry.pending = Null.null
      let waitedFrom = clock->Clock.readTimeRef
      await pending
      switch entry.run->Null.toOption {
      | Some({attempt}) if attempt.openCalls > 0 => await attempt->RowsLoader.landLeftReads
      | _ => ()
      }
      aheadSeconds := aheadSeconds.contents +. clock->Clock.secondsSince(waitedFrom)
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
        entry.profile.stat->Option.forEach(HostState.countHandled)
        isKept := true
      | last =>
        switch last {
        | Some({attempt}) =>
          attempt.isAbandoned = true
          if attempt.readIsPreload {
            entry.profile.readsIsPreload = true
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
        await entry->runOnce(~position, ~isInOrder=true)
        isRunningInOrder := false
        throwIfReadFailed()
        let endedAt = clock->Clock.readTimeRef
        clockAt := Some(endedAt)
        let {profile} = entry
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
      }
    }
    kept := position + 1
  }
  aheadSeconds.contents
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
    // The first batch after a rollback reports it before its own handlers run.
    let loader = RowsLoader.make(~hostState)
    switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) =>
      // Chains together, one waiting for nothing of another's.
      let _ = await runtime
      ->rollbackSubjects(rollback)
      ->Array.map(subjects =>
        runtime->runHandlers(
          subjects->Array.map(subject =>
            makeEntry(subject, ~profile=HandlerProfile.make(~stat=None, ~runsAhead=false))
          ),
          ~loader,
        )
      )
      ->Promise.all
    | None => ()
    }

    let entries = []
    batch.items->Array.forEachWithIndex((item, index) =>
      if item->hasHandler {
        entries
        ->Array.push(
          makeEntry(Item(item), ~item=index, ~profile=runtime->HandlerRuntime.profileOf(item)),
        )
        ->ignore
      }
    )
    let aheadSeconds = await runtime->runHandlers(entries, ~loader)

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

    let handlerDuration = elapsedTimeAfterProcessing -. aheadSeconds
    registerProcessEventBatchMetrics(
      ~logger,
      ~batch,
      ~hostState,
      ~loadDuration=aheadSeconds,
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
