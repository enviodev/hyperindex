exception ProcessingError({message: string, exn: exn, logger: Logger.t})
// A batch its handlers ran whose rows could not be staged for the write.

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

let eventStat = (runtime: HandlerRuntime.t, item: Internal.item) =>
  switch item {
  | Event(_) =>
    Some(
      runtime.params.hostState->HostState.handlerStatFor(
        (item->Internal.castUnsafeEventItem).eventConfig,
      ),
    )
  | Block(_) | Transaction(_) => None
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

// How one run of a handler ended. A stopped run missed a row the batch
// doesn't hold, and was set aside.
type outcome =
  | Finished
  | Failed(exn)
  | Stopped

// One handler run of the batch, in the order the batch keeps them: the
// onRollback runs first, then every item with a handler.
type entry = {
  run: (~startedAt: int) => promise<(RunScope.handlerRun, outcome)>,
  // Its latest run that didn't stop.
  mutable last: option<(RunScope.handlerRun, outcome)>,
  error: exn => exn,
  stat: option<HostState.handlerStat>,
}

@val external queueMicrotask: (unit => unit) => unit = "queueMicrotask"

// Runs user code once against the rows the batch holds. A miss ends the run's
// turn at once, without waiting for the rest of it.
let runAttempt = (
  runtime: HandlerRuntime.t,
  ~subject: RunScope.handlerSubject,
  ~chainLogger,
  ~startedAt,
  invoke: (HandlerRuntime.t, 'a) => promise<unit>,
  arg: 'a,
) => {
  let attempt = HandlerAttempt.make(~startedAt)
  let run: RunScope.handlerRun = {
    subject,
    attempt,
    isResolved: false,
    chainLogger,
    ecosystem: runtime->HandlerRuntime.ecosystem,
  }
  Promise.make((resolve, _) => {
    // Once: a run that settles past its miss stays stopped.
    let isSettled = ref(false)
    let settle = outcome =>
      if !isSettled.contents {
        isSettled := true
        switch outcome {
        | Stopped => ()
        | Finished | Failed(_) => run.isResolved = true
        }
        resolve((run, outcome))
      }

    // A miss settles first: the run waits on it forever. It is set aside only
    // once the code running with it yields, so the other reads it starts
    // together, as in a `Promise.all`, are all asked for in one round.
    attempt.stop = () => {
      attempt.stop = () => ()
      queueMicrotask(() => attempt.isAbandoned = true)
      settle(Stopped)
    }
    switch RunScope.enter(Handler(run), invoke, runtime, arg) {
    | running =>
      running
      ->Promise.thenResolve(_ => settle(Finished))
      ->Promise.catch(exn => {
        settle(Failed(exn->Utils.prettifyExn))
        Promise.resolve()
      })
      ->ignore
    | exception exn => settle(Failed(exn->Utils.prettifyExn))
    }
  })
}

let itemEntry = (runtime: HandlerRuntime.t, item: Internal.item) => {
  let stat = runtime->eventStat(item)
  {
    run: (~startedAt) => {
      let started = stat->Option.map(HostState.startPreloadHandler)
      runtime
      ->runAttempt(
        ~subject=Item(item),
        ~chainLogger=runtime->HandlerRuntime.chainLoggerFor(item),
        ~startedAt,
        invokeHandler,
        item,
      )
      ->Promise.thenResolve(result => {
        switch (stat, started) {
        | (Some(stat), Some(timerRef)) => stat->HostState.endPreloadHandler(timerRef)
        | _ => ()
        }
        result
      })
    },
    last: None,
    error: exn => ProcessingError({
      message: item->handlerErrorMessage,
      exn,
      logger: runtime.params.hostState->HostState.loggerForItem(item),
    }),
    stat,
  }
}

let rollbackEntry = (runtime: HandlerRuntime.t, rollbackRun: rollbackRun) => {
  let chainLogger = (
    runtime.params.hostState->HostState.getChain(~chainId=rollbackRun.chainId)
  ).logger
  {
    run: (~startedAt) =>
      runtime->runAttempt(
        ~subject=Rollback({chainId: rollbackRun.chainId}),
        ~chainLogger,
        ~startedAt,
        invokeRollbackHandler,
        rollbackRun,
      ),
    last: None,
    error: exn => ProcessingError({
      message: `Unexpected error in the onRollback handler for chain ${rollbackRun.chainId->ChainId.toString}. Please handle the error to keep the indexer running smoothly.`,
      exn,
      logger: chainLogger,
    }),
    stat: None,
  }
}

// What a round of misses asks Rust for: one read per table for the ids, and
// one per filter, filters of one shape on one field merged into one.
type rowsAction =
  | Ids({entityConfig: Internal.entityConfig, scope: Internal.chainScope, ids: array<EntityId.t>})
  | Filter({
      entityConfig: Internal.entityConfig,
      scope: Internal.chainScope,
      filter: EntityFilter.t,
    })

let scopeSuffix = (scope: Internal.chainScope) =>
  switch scope {
  | CrossChain => ""
  | Chain(chainId) => `.${chainId->ChainId.toString}`
  }

// Asks Rust for every row the runs missed, in one go, and puts what comes back
// into the batch's tables. The seconds it waited.
let loadMissesOrThrow = async (
  runtime: HandlerRuntime.t,
  ~misses: array<HandlerAttempt.miss>,
  ~requestRows,
) => {
  let hostState = runtime.params.hostState
  let ids = Dict.make()
  let filters = Dict.make()
  misses->Array.forEach(miss =>
    switch miss {
    | ById({entityConfig, scope, entityId}) =>
      let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
      let entityKey = table.entityIdToKey(entityId)
      if !(table.latestEntityChangeById->Utils.Map.has(entityKey)) {
        let groupKey = entityConfig.name ++ scope->scopeSuffix
        let (_, _, groupIds, seen) = switch ids->Utils.Dict.dangerouslyGetNonOption(groupKey) {
        | Some(group) => group
        | None =>
          let group = (entityConfig, scope, [], Utils.Set.make())
          ids->Dict.set(groupKey, group)
          group
        }
        if !(seen->Utils.Set.has(entityKey)) {
          seen->Utils.Set.add(entityKey)->ignore
          groupIds->Array.push(entityId)->ignore
        }
      }
    | ByFilter({entityConfig, scope, filter}) =>
      let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
      let filterKey = filter->EntityFilter.toString(~table=entityConfig.table)
      if !(table->InMemoryTable.Entity.hasIndex)(filterKey) {
        // Every filter gets its index before the rows land, so each row is
        // matched against all of them, whichever merged query brought it.
        table->InMemoryTable.Entity.addEmptyIndex(~filter, ~table=entityConfig.table)
        let groupKey =
          filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++ scope->scopeSuffix
        switch filters->Utils.Dict.dangerouslyGetNonOption(groupKey) {
        | Some((_, _, group)) => group->Array.push(filter)->ignore
        | None => filters->Dict.set(groupKey, (entityConfig, scope, [filter]))
        }
      }
    }
  )
  let actions = []
  ids->Utils.Dict.forEach(((entityConfig, scope, ids, _)) =>
    actions->Array.push(Ids({entityConfig, scope, ids}))->ignore
  )
  filters->Utils.Dict.forEach(((entityConfig, scope, filters)) =>
    filters
    ->EntityFilter.merge
    ->Array.forEach(filter => actions->Array.push(Filter({entityConfig, scope, filter}))->ignore)
  )
  if actions->Utils.Array.isEmpty {
    0.
  } else {
    let conditionsOf = (~entityConfig: Internal.entityConfig, ~scope, ~filter) =>
      LoadFilter.make(
        ~filter=filter->EntityFilter.scoped(~table=entityConfig.table, ~scope),
        ~table=entityConfig.table,
        ~column=field => field.pgDbFieldName,
      )
    let reads = actions->Array.map((action): Runtime.rowsRead =>
      switch action {
      | Ids({entityConfig, scope, ids}) => {
          entity: entityConfig.index,
          chainId: ?(scope->Internal.chainScopeChainId),
          conditions: conditionsOf(
            ~entityConfig,
            ~scope,
            ~filter=EntityFilter.byIds(ids->(Utils.magic: array<EntityId.t> => array<string>)),
          ),
        }
      | Filter({entityConfig, scope, filter}) => {
          entity: entityConfig.index,
          chainId: ?(scope->Internal.chainScopeChainId),
          conditions: conditionsOf(~entityConfig, ~scope, ~filter),
        }
      }
    )
    // Each read is one envio_storage_load_* operation, as a handler writes
    // it: all of them take as long as the request that carries them.
    let storage = hostState->HostState.storage
    let operations = actions->Array.map(action =>
      switch action {
      | Ids({entityConfig, scope}) => (
          entityConfig,
          `${entityConfig.name}.get${scope->scopeSuffix}`,
        )
      | Filter({entityConfig, scope, filter}) => (
          entityConfig,
          filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++ scope->scopeSuffix,
        )
      }
    )
    let timerRefs =
      operations->Array.map(((entityConfig, operation)) =>
        hostState->HostState.startStorageLoad(
          ~storage=storage.entityStoreName(entityConfig),
          ~operation,
        )
      )
    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef
    let results = await requestRows(reads)
    let seconds = clock->Clock.secondsSince(timeRef)
    let client = hostState->HostState.runtime
    actions->Array.forEachWithIndex((action, index) => {
      let read = reads->Array.getUnsafe(index)
      let rows = client->Storage.readRowsOrThrow(
        ~entityConfig=switch action {
        | Ids({entityConfig}) | Filter({entityConfig}) => entityConfig
        },
        ~conditions=read.conditions,
        results->Array.getUnsafe(index),
      )
      let whereSize = switch action {
      | Ids({entityConfig, scope, ids}) =>
        let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
        let found = Dict.make()
        rows->Array.forEach(entity =>
          found->Dict.set(table.entityIdToKey(entity.id->EntityId.unsafeOfString), entity)
        )
        ids->Array.forEach(entityId =>
          table->InMemoryTable.Entity.initValue(
            ~entityId,
            ~entity=found->Utils.Dict.dangerouslyGetNonOption(table.entityIdToKey(entityId)),
          )
        )
        ids->Array.length
      | Filter({entityConfig, scope, filter}) =>
        let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
        rows->Array.forEach(entity =>
          table->InMemoryTable.Entity.initValue(
            ~entityId=entity.id->EntityId.unsafeOfString,
            ~entity=Some(entity),
          )
        )
        // Every row this filter's values could match is now in the table, so
        // a later getWhere naming any of them needs no read of its own.
        table->InMemoryTable.Entity.recordLoadedValues(~filter, ~table=entityConfig.table)
        filter->EntityFilter.valuesCount
      }
      let (entityConfig, operation) = operations->Array.getUnsafe(index)
      hostState->HostState.endStorageLoad(
        timerRefs->Array.getUnsafe(index),
        ~storage=storage.entityStoreName(entityConfig),
        ~operation,
        ~whereSize,
        ~size=rows->Array.length,
      )
    })
    seconds
  }
}

// A run that keeps missing rows past this many rounds reads a chain of rows
// each depending on the last, one round per link.
let maxRounds = 1000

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

// Runs every handler of the batch once against the rows the batch holds, all
// at once. Runs that miss rows stop; the batch asks Rust for every row they
// missed and runs them again, until none misses. Then it keeps the runs in
// event order: a run is kept as it is if no run kept before it wrote what it
// read, and runs again on what the kept runs left otherwise.
let processEventBatch = async (~batch: Batch.t, ~runtime: HandlerRuntime.t, ~requestRows) => {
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

    // The first batch after a rollback reports it before its own handlers run,
    // and is the one that stages the rows the rollback restored.
    let entries = switch hostState->HostState.takeRollbackForHandlers {
    | Some(rollback) =>
      runtime->makeRollbackRuns(rollback)->Array.flat->Array.map(run => runtime->rollbackEntry(run))
    | None => []
    }
    batch.items->Array.forEach(item =>
      if item->hasHandler {
        entries->Array.push(runtime->itemEntry(item))->ignore
      }
    )

    let loadSeconds = ref(0.)
    // How many runs the batch has kept.
    let kept = ref(0)
    let rounds = ref(0)
    // Every run from `from` on, at once, against what is kept so far; then the
    // rows the stopped ones missed, read in one go.
    let discover = async (~from) => {
      rounds := rounds.contents + 1
      if rounds.contents > maxRounds {
        JsError.throwWithMessage(
          `Handlers kept reading rows they had not read before for ${maxRounds->Int.toString} rounds. Each read that depends on the one before it costs a round: read the rows a handler needs together, with Promise.all, where you can.`,
        )
      }
      let pending = entries->Array.slice(~start=from)
      let results = await pending
      ->Array.map(entry => entry.run(~startedAt=kept.contents))
      ->Promise.all
      let misses = []
      results->Array.forEachWithIndex(((run, outcome) as result, index) =>
        switch outcome {
        | Stopped => misses->Array.pushMany(run.attempt->HandlerAttempt.misses)
        | Finished | Failed(_) => (pending->Array.getUnsafe(index)).last = Some(result)
        }
      )
      if misses->Utils.Array.notEmpty {
        loadSeconds :=
          loadSeconds.contents +. (await runtime->loadMissesOrThrow(~misses, ~requestRows))
      }
    }

    await discover(~from=0)
    // In event order: keep a run as it is if no run kept since it started
    // wrote what it read, and run it again on what is kept otherwise. A run
    // that misses a row has the runs after it look for theirs too.
    for index in 0 to entries->Array.length - 1 {
      let entry = entries->Array.getUnsafe(index)
      let current = ref(None)
      while current.contents->Option.isNone {
        switch entry.last {
        | Some((run, _)) as last if run.attempt->HandlerAttempt.isValid => current := last
        | last =>
          last->Option.forEach(((run, _)) => run.attempt.isAbandoned = true)
          let timerRef = clock->Clock.readTimeRef
          let (_, outcome) as result = await entry.run(~startedAt=kept.contents)
          switch outcome {
          | Stopped =>
            entry.last = None
            await discover(~from=index)
          | Finished | Failed(_) =>
            entry.last = Some(result)
            entry.stat->Option.forEach(stat =>
              stat->HostState.recordHandlerDuration(~duration=clock->Clock.secondsSince(timerRef))
            )
          }
        }
      }
      switch current.contents {
      | Some((_, Failed(exn))) => throw(entry.error(exn))
      | Some((run, _)) =>
        run.attempt->HandlerAttempt.keep(~position=kept.contents)
        kept := kept.contents + 1
      | None => ()
      }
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

    let loaderDuration = loadSeconds.contents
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
