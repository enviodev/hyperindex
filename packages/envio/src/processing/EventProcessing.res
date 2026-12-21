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

// How one run of a handler ended.
type outcome =
  | Finished
  | Failed(exn)

// One handler run of the batch, in the order the batch keeps them: the
// onRollback runs first, then every item with a handler.
type entry = {
  run: (
    ~startedAt: int,
    ~isPreload: bool,
    ~rows: HandlerAttempt.rows,
  ) => promise<(RunScope.handlerRun, outcome)>,
  // Its latest run.
  mutable last: option<(RunScope.handlerRun, outcome)>,
  // It ran once: a preload run, the first run of every event.
  mutable preloaded: bool,
  // Its preload run, while it runs: started while the batch keeps the runs
  // before it.
  mutable pendingRun: option<promise<unit>>,
  // Its handler is learned to read nothing but what `predict` names: its
  // event needs no run to find its rows.
  isPredicted: unit => bool,
  // Counts a run whose rows were predicted, for `isPredicted`.
  countPredictedRun: unit => unit,
  // Adds the rows its handler is learned to read, and the batch doesn't
  // hold, to `misses`: those computed from rows the batch holds now.
  predict: array<HandlerAttempt.miss> => unit,
  // Learns from a row a run of it missed: `predicted`, a run whose rows
  // were predicted.
  learn: (HandlerAttempt.miss, ~predicted: bool) => unit,
  error: exn => exn,
  stat: option<HostState.handlerStat>,
}

// Runs user code once against the rows the batch holds, waiting on `rows`
// for those it doesn't hold yet.
let runAttempt = (
  runtime: HandlerRuntime.t,
  ~subject: RunScope.handlerSubject,
  ~chainLogger,
  ~startedAt,
  ~isPreload,
  ~rows,
  invoke: (HandlerRuntime.t, 'a) => promise<unit>,
  arg: 'a,
) => {
  let run: RunScope.handlerRun = {
    subject,
    attempt: HandlerAttempt.make(~startedAt, ~isPreload, ~rows),
    isResolved: false,
    chainLogger,
    ecosystem: runtime->HandlerRuntime.ecosystem,
  }
  let settle = outcome => {
    run.isResolved = true
    (run, outcome)
  }
  switch RunScope.enter(Handler(run), invoke, runtime, arg) {
  | running =>
    running
    ->Promise.thenResolve(_ => settle(Finished))
    ->Promise.catch(exn => Promise.resolve(settle(Failed(exn->Utils.prettifyExn))))
  | exception exn => Promise.resolve(settle(Failed(exn->Utils.prettifyExn)))
  }
}

let itemEntry = (runtime: HandlerRuntime.t, item: Internal.item) => {
  let stat = runtime->eventStat(item)
  {
    run: (~startedAt, ~isPreload, ~rows) => {
      let started = stat->Option.map(HostState.startPreloadHandler)
      runtime
      ->runAttempt(
        ~subject=Item(item),
        ~chainLogger=runtime->HandlerRuntime.chainLoggerFor(item),
        ~startedAt,
        ~isPreload,
        ~rows,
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
    preloaded: false,
    pendingRun: None,
    isPredicted: () =>
      switch item {
      | Event({eventConfig}) =>
        switch LearnedReads.learnedOf(eventConfig) {
        | Some(learned) => learned->LearnedReads.isPredicted
        | None => false
        }
      | Block(_) | Transaction(_) => false
      },
    countPredictedRun: () =>
      switch item {
      | Event({eventConfig}) =>
        LearnedReads.learnedOf(eventConfig)->Option.forEach(LearnedReads.countPredictedRun)
      | Block(_) | Transaction(_) => ()
      },
    predict: misses =>
      switch item {
      | Event({eventConfig}) =>
        switch LearnedReads.learnedOf(eventConfig) {
        | Some(learned) =>
          LearnedReads.predict(
            ~event=item->Ecosystem.getItemEvent(~ecosystem=runtime->HandlerRuntime.ecosystem),
            ~learned,
            ~hostState=runtime.params.hostState,
            ~chainId=item->Internal.getItemChainId,
            ~misses,
          )
        | None => ()
        }
      | Block(_) | Transaction(_) => ()
      },
    learn: (miss, ~predicted) =>
      switch item {
      | Event({eventConfig}) =>
        LearnedReads.learn(
          ~event=item->Ecosystem.getItemEvent(~ecosystem=runtime->HandlerRuntime.ecosystem),
          ~eventConfig,
          ~miss,
          ~predicted,
          ~hostState=runtime.params.hostState,
          ~chainId=item->Internal.getItemChainId,
        )
      | Block(_) | Transaction(_) => ()
      },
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
    run: (~startedAt, ~isPreload, ~rows) =>
      runtime->runAttempt(
        ~subject=Rollback({chainId: rollbackRun.chainId}),
        ~chainLogger,
        ~startedAt,
        ~isPreload,
        ~rows,
        invokeRollbackHandler,
        rollbackRun,
      ),
    last: None,
    preloaded: false,
    pendingRun: None,
    isPredicted: () => false,
    countPredictedRun: () => (),
    predict: _ => (),
    learn: (_, ~predicted as _) => (),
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

// A batch reads its rows a chunk of events at a time, each chunk's read
// running while the next chunks are discovered and the earlier ones kept. The
// first chunk is small, so the batch starts keeping runs soon; each next one
// is twice as large, up to the last size.
let firstChunkSize = 250
let lastChunkSize = 4000

// Where each chunk of `count` events ends.
let chunkEnds = count => {
  let ends = []
  let size = ref(firstChunkSize)
  let end = ref(0)
  while end.contents < count {
    end := Math.Int.min(count, end.contents + size.contents)
    ends->Array.push(end.contents)->ignore
    size := Math.Int.min(lastChunkSize, size.contents * 2)
  }
  ends
}

@val external setImmediate: (unit => unit) => unit = "setImmediate"

// The rows a batch's runs wait on, read from Rust. The misses made while the
// runs have work left go in one read; a row or filter a read in flight
// already brings waits on that read instead.
type rowsLoader = {
  runtime: HandlerRuntime.t,
  requestRows: array<Runtime.rowsRead> => promise<array<StorageClient.queryResult>>,
  // By table, then by row key or `?` and filter: the read in flight
  // bringing it.
  inFlight: Map.t<InMemoryTable.Entity.t, Map.t<string, promise<unit>>>,
  mutable queued: array<HandlerAttempt.miss>,
  mutable queuedKeys: array<(InMemoryTable.Entity.t, string)>,
  // The read the queued misses go in: settled once its rows are in the
  // tables.
  mutable next: option<(promise<unit>, unit => unit, exn => unit)>,
  mutable rounds: int,
  mutable seconds: float,
  // The read that failed, which ends the batch.
  mutable failure: option<exn>,
}

let makeRowsLoader = (runtime, ~requestRows) => {
  runtime,
  requestRows,
  inFlight: Map.make(),
  queued: [],
  queuedKeys: [],
  next: None,
  rounds: 0,
  seconds: 0.,
  failure: None,
}

let pendingOf = (loader: rowsLoader, ~table, ~key) =>
  switch loader.inFlight->Map.get(table) {
  | Some(keys) => keys->Map.get(key)
  | None => None
  }

// Reads every queued miss now.
let readQueued = (loader: rowsLoader) =>
  switch loader.next {
  | None => ()
  | Some((_, resolve, reject)) =>
    let misses = loader.queued
    let keys = loader.queuedKeys
    loader.next = None
    loader.queued = []
    loader.queuedKeys = []
    loader.rounds = loader.rounds + 1
    let read = async () => {
      if loader.rounds > maxRounds {
        JsError.throwWithMessage(
          `Handlers kept reading rows they had not read before for ${maxRounds->Int.toString} rounds. Each read that depends on the one before it costs a round: read the rows a handler needs together, with Promise.all, where you can.`,
        )
      }
      await loader.runtime->loadMissesOrThrow(~misses, ~requestRows=loader.requestRows)
    }
    read()
    ->Promise.thenResolve(seconds => {
      loader.seconds = loader.seconds +. seconds
      keys->Array.forEach(((table, key)) =>
        switch loader.inFlight->Map.get(table) {
        | Some(inFlight) => inFlight->Map.delete(key)->ignore
        | None => ()
        }
      )
      resolve()
    })
    ->Promise.catch(exn => {
      loader.failure = Some(exn)
      reject(exn)
      Promise.resolve()
    })
    ->ignore
  }

// Resolves once the batch holds the row or the filter's rows.
let waitForRow = (loader: rowsLoader, miss: HandlerAttempt.miss) => {
  let hostState = loader.runtime.params.hostState
  let (table, key) = switch miss {
  | ById({entityConfig, scope, entityId}) =>
    let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
    (table, table.entityIdToKey(entityId))
  | ByFilter({entityConfig, scope, filter}) => (
      hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope),
      "?" ++ filter->EntityFilter.toString(~table=entityConfig.table),
    )
  }
  switch loader->pendingOf(~table, ~key) {
  | Some(pending) => pending
  | None =>
    let pending = switch loader.next {
    | Some((pending, _, _)) => pending
    | None =>
      let resolveRef = ref(() => ())
      let rejectRef = ref(_ => ())
      let pending = Promise.make((resolve, reject) => {
        resolveRef := resolve
        rejectRef := reject
      })
      // Handled by the runs that wait on it; one that ended the batch
      // waits for nothing.
      pending->Promise.catch(_ => Promise.resolve())->ignore
      loader.next = Some((pending, resolveRef.contents, rejectRef.contents))
      // Once the runs have done what they can without it.
      setImmediate(() => loader->readQueued)
      pending
    }
    loader.queued->Array.push(miss)->ignore
    loader.queuedKeys->Array.push((table, key))->ignore
    let inFlight = switch loader.inFlight->Map.get(table) {
    | Some(inFlight) => inFlight
    | None =>
      let inFlight = Map.make()
      loader.inFlight->Map.set(table, inFlight)
      inFlight
    }
    inFlight->Map.set(key, pending)
    pending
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

// Runs every handler of the batch at once against the rows the batch holds,
// each waiting for the rows it misses while the batch reads them from Rust,
// except those whose rows its handler is learned to read: those are read
// ahead. Then it keeps the runs in event order: a run is kept as it is if no
// run kept before it wrote what it read, and runs again on what the kept runs
// left otherwise.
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

    LearnedReads.startBatch()
    let loader = runtime->makeRowsLoader(~requestRows)
    let kept = ref(0)
    // Where the walk below is: the entry it runs, and where its chunk ends.
    let walkIndex = ref(0)
    let walkChunkEnd = ref(0)
    let rediscoveredUntil = ref(0)
    let rec rowsFor = (entry, ~predicted): HandlerAttempt.rows => {
      wait: miss => {
        entry.learn(miss, ~predicted)

        // A predicted run missed a row: the rest of its chunk may too, so
        // its events not run yet run now, at once, their misses read with
        // this one, rather than one read each as the walk reaches them.
        if predicted && rediscoveredUntil.contents < walkChunkEnd.contents {
          rediscoveredUntil := walkChunkEnd.contents
          for index in walkIndex.contents + 1 to walkChunkEnd.contents - 1 {
            let other = entries->Array.getUnsafe(index)
            if !other.preloaded {
              other.preloaded = true
              other.pendingRun = Some(
                other.run(
                  ~startedAt=kept.contents,
                  ~isPreload=true,
                  ~rows=rowsFor(other, ~predicted=false),
                )->Promise.thenResolve(result => other.last = Some(result)),
              )
            }
          }
        }
        loader->waitForRow(miss)
      },
      filterPending: (~table, ~filterKey) => loader->pendingOf(~table, ~key="?" ++ filterKey),
    }
    // Throws what ended the batch: a failed read, which the runs waiting on
    // it failed with too.
    let throwIfReadFailed = () =>
      switch loader.failure {
      | Some(exn) => throw(exn)
      | None => ()
      }

    // A chunk at a time: the rows its handlers are learned to read and the
    // first rows its other events' runs miss are read at once, while the
    // next chunks start and the earlier ones are kept. Those runs wait on
    // what they miss and go on, a read for each round of misses.
    let ends = chunkEnds(entries->Array.length)
    let prepare = async (~from, ~until) => {
      let predicted = []
      let runs = []
      for index in from to until - 1 {
        let entry = entries->Array.getUnsafe(index)
        if entry.isPredicted() {
          predicted->Array.push(entry)->ignore
        } else {
          entry.preloaded = true
          runs
          ->Array.push(
            entry.run(
              ~startedAt=0,
              ~isPreload=true,
              ~rows=rowsFor(entry, ~predicted=false),
            )->Promise.thenResolve(result => entry.last = Some(result)),
          )
          ->ignore
        }
      }
      // A stage at a time: the rows the learned recipes name from the rows
      // the batch holds, until they name none it doesn't hold.
      let isDone = ref(false)
      while !isDone.contents {
        let misses = []
        predicted->Array.forEach(entry => entry.predict(misses))
        if misses->Utils.Array.isEmpty {
          isDone := true
        } else {
          let waits = misses->Array.map(miss => loader->waitForRow(miss))
          loader->readQueued
          let _ = await Promise.all(waits)
        }
      }
      let _ = await Promise.all(runs)
    }
    let chunkReady = ends->Array.mapWithIndex((until, chunk) =>
      // Settles with the read that failed, if one did: a later chunk's may
      // fail once the batch no longer waits on it.
      prepare(~from=chunk === 0 ? 0 : ends->Array.getUnsafe(chunk - 1), ~until)
      ->Promise.thenResolve(_ => None)
      ->Promise.catch(exn => Promise.resolve(Some(exn)))
    )
    // In event order: keep a run as it is if no run kept since it started
    // wrote what it read, and run it again on what is kept otherwise. A run
    // reading context.isPreload is never kept from a preload run.
    let chunk = ref(-1)
    for index in 0 to entries->Array.length - 1 {
      if chunk.contents < 0 || index === ends->Array.getUnsafe(chunk.contents) {
        chunk := chunk.contents + 1
        walkChunkEnd := ends->Array.getUnsafe(chunk.contents)
        switch await chunkReady->Array.getUnsafe(chunk.contents) {
        | Some(exn) => throw(exn)
        | None => ()
        }
      }
      walkIndex := index
      let entry = entries->Array.getUnsafe(index)
      switch entry.pendingRun {
      | Some(pendingRun) =>
        entry.pendingRun = None
        await pendingRun
        throwIfReadFailed()
      | None => ()
      }
      let current = ref(None)
      while current.contents->Option.isNone {
        switch entry.last {
        | Some((run, _)) as last if run.attempt->HandlerAttempt.isValid => current := last
        | last =>
          last->Option.forEach(((run, _)) => run.attempt.isAbandoned = true)
          let timerRef = clock->Clock.readTimeRef
          // The first run of an event is a preload run.
          let isPreload = !entry.preloaded
          let predicted = !entry.preloaded
          if predicted {
            entry.countPredictedRun()
          }
          entry.preloaded = true
          let result = await entry.run(
            ~startedAt=kept.contents,
            ~isPreload,
            ~rows=rowsFor(entry, ~predicted),
          )
          throwIfReadFailed()
          entry.last = Some(result)
          entry.stat->Option.forEach(stat =>
            stat->HostState.recordHandlerDuration(~duration=clock->Clock.secondsSince(timerRef))
          )
        }
      }
      switch current.contents {
      | Some((_, Failed(exn))) => throw(entry.error(exn))
      | Some((run, Finished)) =>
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
