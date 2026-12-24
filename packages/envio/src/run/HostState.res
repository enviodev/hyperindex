// Per-(contract, event) handler counters rendered into the
// envio_processing_handler_* and envio_preload_handler_* metrics.
type handlerStat = {
  contract: string,
  event: string,
  mutable processingSeconds: float,
  // Floats: cumulative counters outgrow int32.
  mutable processingCount: float,
  // Wall-clock preload time: overlapping preloads of the same handler count once.
  mutable preloadSeconds: float,
  mutable preloadCount: float,
  // Cumulative per-call preload time; exceeds preloadSeconds under parallel execution.
  mutable preloadSecondsTotal: float,
  mutable preloadPendingCount: int,
  mutable preloadPendingTimerRef: Clock.timeRef,
  clock: Clock.t,
}

// Per-(storage, operation) load counters rendered into the
// envio_storage_load_* metrics.
type storageLoadStat = {
  operation: string,
  storage: string,
  // Wall-clock load time: overlapping loads of the same operation count once.
  mutable seconds: float,
  mutable secondsTotal: float,
  mutable count: float,
  mutable whereSize: float,
  mutable size: float,
  mutable pendingCount: int,
  mutable pendingTimerRef: Clock.timeRef,
  // Where the reads Rust timed end, by its clock.
  mutable readUntilMs: float,
}

// What JavaScript keeps of a chain: what turns built items back into what a
// handler receives, the chain's logger and its in-memory entity partition.
// Its fetching parts and where it got to live in the Rust indexer.
type chain = {
  logger: Logger.t,
  // The chain's registrations, by the index built items carry.
  itemContext: StoredItems.context,
  // In-memory tables for the entities whose rows belong to a single chain, as
  // `t.entities` holds the cross-chain ones.
  mutable entities: dict<InMemoryTable.Entity.t>,
  onRollbackHandlers: array<Internal.onRollbackHandler>,
}

type rolledBackChain = {
  chainId: ChainId.t,
  progressBlockBefore: int,
  progressBlockAfter: int,
}

type changedEntityId = {
  entityName: string,
  entityId: EntityId.t,
  scope: Internal.chainScope,
}

// What the next batch reports to `indexer.onRollback`, before its own handlers
// run. Rollbacks that land before a batch runs merge into one.
type rollbackForHandlers = {
  // By chain id.
  chains: dict<rolledBackChain>,
  // Everything the pending rollback diff changes, all the merged rollbacks
  // included: each rollback recomputes the diff from the merged floors.
  changedEntityIds: array<changedEntityId>,
}

// One `context.effect(...)` call of a handler's run, in the shape the test
// indexer lists it. `output` is set once the call resolves.
type effectCall = {input: Internal.effectInput, output?: Internal.effectOutput}

// A plain assignment: an output may be undefined, which `Some` would box.
@set external setEffectCallOutput: (effectCall, Internal.effectOutput) => unit = "output"

// Told of every effect call a handler makes in its run proper, as the call
// starts.
type effectCallRecorder = (
  ~effectName: string,
  ~chainId: ChainId.t,
  ~blockNumber: int,
  effectCall,
) => unit

type awaitedRows = {
  resolve: ((array<StorageClient.queryResult>, array<Runtime.readTime>)) => unit,
  reject: exn => unit,
}

type t = {
  config: Config.t,
  logger: Logger.t,
  clock: Clock.t,
  storage: Persistence.storage,
  chains: dict<chain>,
  // Fetching, batching, rollback and the run's phases, in Rust. Asks what it
  // needs through `dispatch`, which RuntimeHost wires before `startRuntime`.
  runtime: Runtime.t,
  dispatch: ref<Runtime.request => unit>,
  // Builds every chain in Rust and starts its loops. None once started.
  mutable startRuntime: option<unit => unit>,
  // --- In-memory store: entity and effect tables. ---
  // Cross-chain entities only; each chain holds its own partition for the
  // per-chain ones. Of the running batch, by entity name, each made when it is
  // first reached.
  mutable entities: dict<InMemoryTable.Entity.t>,
  // The chains whose rows keep history in the running batch.
  mutable historyChainIds: array<ChainId.t>,
  effectState: EffectState.t,
  // The effect cache tables the storage holds, by table name, each with the
  // row count read at startup plus what this process has written since.
  storedEffectCaches: dict<Persistence.effectCacheRecord>,
  // The effects any run registered and what their deliveries start from, as
  // storage held them when the run started.
  resumedEffects: StorageClient.resumedEffects,
  // Stages what a batch's handlers left to write into the runtime's arenas.
  stageBatch: Storage.stager,
  // Taken by the next batch to run, the one that carries the rollback.
  mutable rollbackForHandlers: option<rollbackForHandlers>,
  // Last checkpoint each chain has persisted to the db.
  mutable committedFrontier: Frontier.t,
  // Last block of each chain whose changes are in the db: what an in-memory
  // change is compared against to tell whether it is written.
  mutable writtenBlocks: WrittenBlocks.t,
  // The effect calls in flight. Replaced by a rollback, so a call from before
  // it is known by its manager: nothing after it joins the call, and its output
  // is not kept.
  mutable loadManager: LoadManager.t,
  // The single fatal-error handler.
  onError: ErrorHandling.t => unit,
  // Invoked once when the indexer has finished: everything processed and
  // written. Whoever started the run decides what finishing means.
  onExit: unit => unit,
  // Told, in the processing pass that gets it there, that a run holding its
  // realtime transitions has gone as far as it can on its own. The test
  // runner's stand-in supervisor releases from it, so the release lands at a
  // point in the indexer's own progress rather than on a timer.
  onArrivedAtHead: option<unit => unit>,
  // Set once on any fatal error, so a single failure quiesces the indexer.
  mutable isStopped: bool,
  // Whether a read effect's failed attempt in a handler's run is retried. Off
  // for the test indexer, which reports the function's error instead.
  effectRetries: bool,
  // Only the test indexer passes one, so a running indexer records nothing.
  effectCallRecorder: option<effectCallRecorder>,
  // Whether a delivery a handler calls is saved and sent. Off for the test
  // indexer, which only lists the call.
  runsDeliveries: bool,
  // Every effect the handler files created, with the id storage registered it
  // under. A delivery is saved under its effect's id, so one created later
  // has none. Empty for a run that sends nothing.
  effectIds: Map.t<Internal.effect, int>,
  deliveries: Delivery.t,
  // Staged with their batch, joining their lanes once its write commits.
  mutable stagedDeliveries: array<Persistence.delivery>,
  // Only the test indexer passes one: told what each batch staged, and where
  // each write leaves the committed frontier, it keeps the committed entities
  // its getters read.
  onStaged: option<(~batch: Batch.t, ~updatedEntities: array<Persistence.updatedEntity>) => unit>,
  onCommitted: option<Frontier.t => unit>,
  // A batch's handlers are running. They run on after a stop, until their
  // work settles.
  mutable isRunningHandlers: bool,
  // The reads of rows a batch's handlers wait on, by number: settled by the
  // `RowsAnswer` request that answers each, or by a stop.
  awaitedRows: Map.t<int, awaitedRows>,
  // The reads bringing rows into Rust's memory, by number: settled with false
  // when storage refused them, or by a stop.
  awaitedBringing: Map.t<int, bool => unit>,
  mutable nextRead: int,
  // --- Metric counters, rendered by Rust at scrape time. ---
  mutable preloadSeconds: float,
  mutable processingSeconds: float,
  // One stat per contract/event metric series. Per-chain event configs share a
  // series, so the by-config map only spares a run from building the key.
  handlerStatBySeries: dict<handlerStat>,
  handlerStatByEventConfig: Utils.Map.t<Internal.eventConfig, handlerStat>,
  storageLoadStats: dict<storageLoadStat>,
}

let make = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~indexer: Runtime.t,
  ~chains: array<chain>,
  // What Rust builds each chain from, and a test's sources for it.
  ~registrations: Core.compiledRegistrations,
  ~startChains: array<Runtime.startChain>=[],
  ~scriptedSources: array<Core.scriptedSource>=[],
  ~sourceTiming: Runtime.nativeTiming={},
  ~committedFrontier=Frontier.empty(),
  ~writtenBlocks=WrittenBlocks.make(),
  ~storedEffectCaches=Dict.make(),
  ~resumedEffects: StorageClient.resumedEffects={effects: [], pending: [], rollbackBoundaries: []},
  ~onError: ErrorHandling.t => unit,
  ~onExit,
  ~onArrivedAtHead=?,
  ~clock=Clock.real,
  ~effectRetries=true,
  ~effectCallRecorder=?,
  ~runsDeliveries=true,
  ~registeredEffects: array<(Internal.effect, int)>=[],
  ~onStaged=?,
  ~onCommitted=?,
) => {
  let dispatch = ref((_: Runtime.request) => ())
  let chainsById = Dict.make()
  chains->Array.forEach((chain: chain) => {
    chainsById->ChainId.Dict.set(chain.itemContext.chainId, chain)
  })
  let startRuntime = () =>
    indexer->Runtime.start(
      ~sourceTiming,
      ~registrations,
      ~chains=startChains,
      ~scriptedSources,
      ~logger,
      ~clock,
      ~dispatch=request => dispatch.contents(request),
    )
  {
    config,
    logger,
    clock,
    storage,
    chains: chainsById,
    runtime: indexer,
    dispatch,
    startRuntime: Some(startRuntime),
    entities: Dict.make(),
    historyChainIds: [],
    effectState: EffectState.make(~clock, ()),
    storedEffectCaches,
    resumedEffects,
    stageBatch: Storage.makeStager(indexer),
    rollbackForHandlers: None,
    committedFrontier,
    writtenBlocks,
    loadManager: LoadManager.make(),
    onError,
    onExit,
    onArrivedAtHead,
    isStopped: false,
    effectRetries,
    effectCallRecorder,
    runsDeliveries,
    effectIds: Map.fromArray(registeredEffects),
    deliveries: Delivery.make(),
    stagedDeliveries: [],
    onStaged,
    onCommitted,
    isRunningHandlers: false,
    awaitedRows: Map.make(),
    awaitedBringing: Map.make(),
    nextRead: 0,
    preloadSeconds: 0.,
    processingSeconds: 0.,
    handlerStatBySeries: Dict.make(),
    handlerStatByEventConfig: Utils.Map.make(),
    storageLoadStats: Dict.make(),
  }
}

let makeFromDbState = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~indexer: Indexer.t,
  ~registrations: HandlerRegister.registrations,
  ~sourceTiming=?,
  ~onError,
  ~onExit,
  ~onArrivedAtHead=?,
  ~effectRetries=?,
  ~effectCallRecorder=?,
  ~runsDeliveries=?,
  ~registeredEffects=?,
  ~onStaged=?,
  ~onCommitted=?,
  // The test indexer's `simulate` items as JSON, by chain id.
  ~simulateByChainId=Dict.make(),
  // A test's sources: the chain each serves fetches from them instead of
  // config.yaml's.
  ~scriptedSources=[],
) => {
  let clock =
    sourceTiming->Option.flatMap((timing: Runtime.timing) => timing.clock)->Option.getOr(Clock.real)
  let chains = []
  let startChains = []
  indexer
  ->Indexer.chains
  ->Array.forEach(({id: chainId}) => {
    let chainConfig = config.chainMap->ChainMap.get(Config.getChain(config, ~chainId))
    let logger = logger->Logger.withChainId(chainId)
    chains
    ->Array.push({
      logger,
      itemContext: {
        chainId,
        ecosystem: chainConfig.ecosystem,
        contracts: chainConfig.contracts,
        registrations,
      },
      entities: Dict.make(),
      onRollbackHandlers: registrations.onRollbackHandlers,
    })
    ->ignore
    startChains
    ->Array.push({
      Runtime.chainId,
      boundFieldsJson: logger.boundFieldsJson,
      simulate: ?(simulateByChainId->Dict.get(chainId->ChainId.toString)),
    })
    ->ignore
  })

  let storedEffectCaches = indexer->Indexer.storedEffectCaches->Storage.effectCacheRecordsOf
  let state = make(
    ~config,
    ~logger,
    ~storage,
    ~indexer,
    ~registrations=registrations.compiled,
    ~chains,
    ~startChains,
    ~scriptedSources,
    ~sourceTiming=?sourceTiming->Option.map(Runtime.nativeTimingOf),
    ~effectRetries?,
    ~effectCallRecorder?,
    ~runsDeliveries?,
    ~registeredEffects?,
    ~onStaged?,
    ~onCommitted?,
    ~committedFrontier=indexer->Indexer.committedFrontier,
    ~writtenBlocks=indexer
    ->Indexer.chains
    ->Array.map(chain => (chain.id, chain.progressBlockNumber))
    ->WrittenBlocks.fromEntries,
    ~storedEffectCaches,
    ~resumedEffects=indexer->Indexer.resumedEffects,
    ~onError,
    ~onExit,
    ~onArrivedAtHead?,
    ~clock,
  )
  storedEffectCaches->Utils.Dict.forEach(({effectName, count, scope}) => {
    state.effectState->EffectState.setUnregisteredCacheCount(~effectName, ~scope, ~count)
  })
  state
}

// The single fatal-error handler. Stops every loop before reporting, and only
// reports the first error so redundant handlers (eg an error caught in two
// nested scopes) don't double-report.
let errorExit = (state: t, errHandler) =>
  if !state.isStopped {
    state.isStopped = true
    state.runtime->Runtime.stop
    state.onError(errHandler)
  }

let unexpectedErrorMsg = "Indexer has failed with an unexpected error"

let stoppedWhileReading = () =>
  Utils.Error.make("The indexer stopped while a batch waited for its rows")

// Halt the loops without reporting an error, eg to hand the shared db over to a
// resumed indexer in tests.
let stop = (state: t) => {
  state.isStopped = true
  state.runtime->Runtime.stop
  let awaited = state.awaitedRows->Map.values->Iterator.toArray
  state.awaitedRows->Map.clear
  awaited->Array.forEach(({reject}) => reject(stoppedWhileReading()))
  let bringing = state.awaitedBringing->Map.values->Iterator.toArray
  state.awaitedBringing->Map.clear
  bringing->Array.forEach(resolve => resolve(false))
}

// The rows of `reads`, read while the handlers go on.
let readRows = (state: t, reads) =>
  Promise.make((resolve, reject) => {
    if state.isStopped {
      reject(stoppedWhileReading())
    } else {
      let read = state.nextRead
      state.nextRead = read + 1
      state.awaitedRows->Map.set(read, {resolve, reject})
      state.runtime->Runtime.readRows(read, reads)
    }
  })

// Resolves once the rows are in Rust's memory, or with false when they can't be
// brought there.
let bringRows = (state: t, ~position, rows) =>
  Promise.make((resolve, _) => {
    if state.isStopped {
      resolve(false)
    } else {
      let read = state.nextRead
      state.nextRead = read + 1
      state.awaitedBringing->Map.set(read, resolve)
      state.runtime->Runtime.bringRows(read, ~position, rows)
    }
  })

// The rows asked for by events up to `position` are waited for now.
let hurryRows = (state: t, ~position) =>
  if state.awaitedBringing->Map.size > 0 {
    state.runtime->Runtime.hurryRows(~position)
  }

let getChain = (state: t, ~chainId: ChainId.t): chain =>
  switch state.chains->ChainId.Dict.dangerouslyGetNonOption(chainId) {
  | Some(chain) => chain
  | None =>
    // Should be unreachable: every configured chain is made at startup
    JsError.throwWithMessage("No chain with id " ++ chainId->ChainId.toString ++ " found")
  }

// Built on the item's chain logger, so the chain id leads every item's line.
let loggerForItem = (state: t, item: Internal.item) =>
  item->Ecosystem.loggerForItem(
    ~ecosystem=state.config.ecosystem,
    ~logger=(state->getChain(~chainId=item->Internal.getItemChainId)).logger,
  )

// A load groups calls from many items, so its lines name the chain it reads,
// not an item.
let loggerForScope = (state: t, scope: Internal.chainScope) =>
  switch scope {
  | Chain(chainId) => (state->getChain(~chainId)).logger
  | CrossChain => state.logger
  }

// --- Read accessors. Modules read state through these and change it only
// through the operations below. Accessors
// returning a mutable dict/array let callers mutate the container in place (eg
// insert an entity table). ---

let config = (state: t) => state.config
let logger = (state: t) => state.logger
let clock = (state: t) => state.clock
// Committed effect outputs are dropped once memory holds this many.
let inMemoryObjectsTarget = (state: t) => state.config.inMemoryObjectsTarget->Int.toFloat
let storage = (state: t) => state.storage
let runtime = (state: t) => state.runtime
let chains = (state: t) => state.chains
let chainIds = (state: t) =>
  state.chains->Dict.valuesToArray->Array.map(chain => chain.itemContext.chainId)

let historyChainIds = (state: t) => state.historyChainIds

// The running batch's tables of one scope, by entity name.
let entityTables = (state: t, ~scope: Internal.chainScope) =>
  switch scope {
  | CrossChain => state.entities
  | Chain(chainId) => (state->getChain(~chainId)).entities
  }

// Every table the running batch reached, in the order of the entities.
let eachEntityTable = (state: t, fn: InMemoryTable.Entity.t => unit) =>
  state.config.userEntities->Array.forEach(entityConfig => {
    let visit = tables =>
      switch tables->Utils.Dict.dangerouslyGetNonOption(entityConfig.name) {
      | Some(table) => fn(table)
      | None => ()
      }
    if entityConfig.crossChain {
      visit(state.entities)
    } else {
      state.chains->Utils.Dict.forEach(chain => visit(chain.entities))
    }
  })
let effectState = (state: t) => state.effectState
let storedEffectCaches = (state: t) => state.storedEffectCaches
let committedFrontier = (state: t) => state.committedFrontier
let writtenBlocks = (state: t) => state.writtenBlocks

// RuntimeHost's answer to what the runtime asks.
let bindDispatch = (state: t, dispatch) => state.dispatch := dispatch

// Rust may ask its first questions before this returns, so the dispatch is
// bound first.
let startRuntime = (state: t) =>
  switch state.startRuntime {
  | Some(start) =>
    state.startRuntime = None
    start()
  | None => ()
  }

let loadManager = (state: t) => state.loadManager
let onExit = (state: t) => state.onExit
let onArrivedAtHead = (state: t) => state.onArrivedAtHead
let isStopped = (state: t) => state.isStopped
let effectRetries = (state: t) => state.effectRetries
let effectCallRecorder = (state: t) => state.effectCallRecorder
let resumedEffects = (state: t) => state.resumedEffects
let runsDeliveries = (state: t) => state.runsDeliveries
// The id storage registered the effect under: None for one created after the
// run started.
let effectIdOf = (state: t, effect: Internal.effect) => state.effectIds->Map.get(effect)
let effectIds = (state: t) => state.effectIds
let deliveries = (state: t) => state.deliveries

let queueDelivery = (state: t, queued: Delivery.queued) =>
  state.deliveries.queued->Array.push(queued)->ignore

let isRunningHandlers = (state: t) => state.isRunningHandlers
let setRunningHandlers = (state: t, isRunningHandlers) =>
  state.isRunningHandlers = isRunningHandlers
let stageBatch = (state: t) => state.stageBatch
let onStaged = (state: t) => state.onStaged
let onCommitted = (state: t) => state.onCommitted

// What only JavaScript counts, cumulative since the process started: what it
// answers when Rust asks for a scrape, or a worker reports to its supervisor.
let hostCounters = (state: t): HostCounters.t => {
  {
    preloadSeconds: state.preloadSeconds,
    processingSeconds: state.processingSeconds,
    handlers: state.handlerStatBySeries
    ->Dict.valuesToArray
    ->Array.map(s => {
      HostCounters.contract: s.contract,
      event: s.event,
      processingSeconds: s.processingSeconds,
      processingCount: s.processingCount,
      preloadSeconds: s.preloadSeconds,
      preloadCount: s.preloadCount,
      preloadSecondsTotal: s.preloadSecondsTotal,
    }),
    effects: state.effectState->EffectState.toMetrics,
    storageLoads: state.storageLoadStats
    ->Dict.valuesToArray
    ->Array.map(s => {
      HostCounters.operation: s.operation,
      storage: s.storage,
      seconds: s.seconds,
      secondsTotal: s.secondsTotal,
      count: s.count,
      whereSize: s.whereSize,
      size: s.size,
    }),
  }
}

// --- Metric counters. ---

let recordBatchDurations = (state: t, ~loadDuration, ~handlerDuration) => {
  state.preloadSeconds = state.preloadSeconds +. loadDuration
  state.processingSeconds = state.processingSeconds +. handlerDuration
}

let getHandlerStat = (state: t, ~contract, ~event) => {
  // Length-prefixed so names containing the separator can't collide.
  let key = contract->String.length->Int.toString ++ ":" ++ contract ++ event
  switch state.handlerStatBySeries->Utils.Dict.dangerouslyGetNonOption(key) {
  | Some(stat) => stat
  | None =>
    let stat: handlerStat = {
      contract,
      event,
      processingSeconds: 0.,
      processingCount: 0.,
      preloadSeconds: 0.,
      preloadCount: 0.,
      preloadSecondsTotal: 0.,
      preloadPendingCount: 0,
      preloadPendingTimerRef: %raw(`null`),
      clock: state.clock,
    }
    state.handlerStatBySeries->Dict.set(key, stat)
    stat
  }
}

let handlerStatFor = (state: t, eventConfig: Internal.eventConfig) =>
  switch state.handlerStatByEventConfig->Utils.Map.get(eventConfig) {
  | Some(stat) => stat
  | None =>
    let stat = state->getHandlerStat(~contract=eventConfig.contractName, ~event=eventConfig.name)
    state.handlerStatByEventConfig->Utils.Map.set(eventConfig, stat)->ignore
    stat
  }

let recordHandlerDuration = (stat: handlerStat, ~duration) =>
  stat.processingSeconds = stat.processingSeconds +. duration

// Once per event, whichever of its runs was kept.
let countHandled = (stat: handlerStat) => stat.processingCount = stat.processingCount +. 1.

let startPreloadHandler = (stat: handlerStat) => {
  let timerRef = stat.clock->Clock.readTimeRef
  if stat.preloadPendingCount === 0 {
    stat.preloadPendingTimerRef = timerRef
  }
  stat.preloadPendingCount = stat.preloadPendingCount + 1
  timerRef
}

let endPreloadHandler = (stat: handlerStat, timerRef) => {
  stat.preloadPendingCount = stat.preloadPendingCount - 1
  if stat.preloadPendingCount === 0 {
    stat.preloadSeconds =
      stat.preloadSeconds +. stat.clock->Clock.secondsSince(stat.preloadPendingTimerRef)
  }
  stat.preloadSecondsTotal = stat.preloadSecondsTotal +. stat.clock->Clock.secondsSince(timerRef)
  stat.preloadCount = stat.preloadCount +. 1.
}

// A run at the front that wasn't kept. It is known for one only once it is over.
let recordPreload = (stat: handlerStat, ~duration) => {
  stat.preloadSeconds = stat.preloadSeconds +. duration
  stat.preloadSecondsTotal = stat.preloadSecondsTotal +. duration
  stat.preloadCount = stat.preloadCount +. 1.
}

let getStorageLoadStat = (state: t, ~storage, ~operation) => {
  // Length-prefixed so names containing the separator can't collide.
  let key = storage->String.length->Int.toString ++ ":" ++ storage ++ operation
  switch state.storageLoadStats->Utils.Dict.dangerouslyGetNonOption(key) {
  | Some(stat) => stat
  | None =>
    let stat: storageLoadStat = {
      operation,
      storage,
      seconds: 0.,
      secondsTotal: 0.,
      count: 0.,
      whereSize: 0.,
      size: 0.,
      pendingCount: 0,
      pendingTimerRef: %raw(`null`),
      readUntilMs: 0.,
    }
    state.storageLoadStats->Dict.set(key, stat)
    stat
  }
}

let startStorageLoad = (state: t, ~storage, ~operation) => {
  let stat = state->getStorageLoadStat(~storage, ~operation)
  if stat.pendingCount === 0 {
    stat.pendingTimerRef = state.clock->Clock.readTimeRef
  }
  stat.pendingCount = stat.pendingCount + 1
  state.clock->Clock.readTimeRef
}

let endStorageLoad = (state: t, timerRef, ~storage, ~operation, ~whereSize, ~size) => {
  let stat = state->getStorageLoadStat(~storage, ~operation)
  stat.pendingCount = stat.pendingCount - 1
  if stat.pendingCount === 0 {
    stat.seconds = stat.seconds +. state.clock->Clock.secondsSince(stat.pendingTimerRef)
  }
  stat.secondsTotal = stat.secondsTotal +. state.clock->Clock.secondsSince(timerRef)
  stat.count = stat.count +. 1.
  stat.whereSize = stat.whereSize +. whereSize->Int.toFloat
  stat.size = stat.size +. size->Int.toFloat
}

// A read of entity rows, which Rust makes and times.
let recordStorageRead = (
  state: t,
  ~storage,
  ~operation,
  ~time as {startedMs, seconds}: Runtime.readTime,
  ~whereSize,
  ~size,
) => {
  let stat = state->getStorageLoadStat(~storage, ~operation)
  let endedMs = startedMs +. seconds *. 1000.
  stat.seconds =
    stat.seconds +. Math.max(0., endedMs -. Math.max(startedMs, stat.readUntilMs)) /. 1000.
  stat.readUntilMs = Math.max(stat.readUntilMs, endedMs)
  stat.secondsTotal = stat.secondsTotal +. seconds
  stat.count = stat.count +. 1.
  stat.whereSize = stat.whereSize +. whereSize->Int.toFloat
  stat.size = stat.size +. size->Int.toFloat
}

// --- Store domain operations. ---

// Keeps the rollback for the next batch's onRollback handlers. A chain moved by
// a rollback still waiting for its batch keeps where it was before that one.
let recordRollbackForHandlers = (
  state: t,
  ~progressBeforeRollback: array<Runtime.chainBlock>,
  ~progressedChains: array<Runtime.progressedChain>,
  ~changedEntityIds,
) => {
  let chains = switch state.rollbackForHandlers {
  | Some({chains}) => chains
  | None => Dict.make()
  }
  progressBeforeRollback->Array.forEach(({chainId, blockNumber}) => {
    let progressBlockAfter = (
      progressedChains->Array.find(chain => chain.chainId === chainId)->Option.getOrThrow
    ).progressBlockNumber
    let progressBlockBefore = switch chains->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(pending) => pending.progressBlockBefore
    | None => blockNumber
    }
    chains->ChainId.Dict.set(chainId, {chainId, progressBlockBefore, progressBlockAfter})
  })
  state.rollbackForHandlers = Some({chains, changedEntityIds})
}

let takeRollbackForHandlers = (state: t) => {
  let rollback = state.rollbackForHandlers
  state.rollbackForHandlers = None
  rollback
}

// Where a committed write left the stored frontier and written blocks. Rows
// staged since belong to later blocks, so dropping what is written can't drop
// one unwritten.
let markCommitted = (state: t, ~frontier: Frontier.t, ~writtenBlocks: WrittenBlocks.t) => {
  state.committedFrontier = Frontier.mergeMax(state.committedFrontier, frontier)
  state.writtenBlocks = WrittenBlocks.mergeMax(state.writtenBlocks, writtenBlocks)
}

// Drops every row the entity tables hold: they hold the rows of one batch,
// and Rust keeps them past it.
let resetEntityTables = (state: t) => {
  state.entities = Dict.make()
  state.chains->Utils.Dict.forEach(chain => chain.entities = Dict.make())
}

// Again, though the last batch's end did: a run it set aside may have reached
// a table since, which keeps changes as that batch did.
let startBatch = (state: t, ~historyChainIds) => {
  state->resetEntityTables
  state.historyChainIds = historyChainIds
}

// Drops what JavaScript holds of the state a rollback took back: the entity
// tables, effect outputs, and the blocks written past where the rollback left
// each chain it moved. Rust keeps the rows it restores, which the batch that
// carries the rollback writes.
let beginRollback = (
  state: t,
  ~bounds: StorageClient.frontier,
  ~committedProgress: array<Runtime.chainBlock>,
) => {
  state.writtenBlocks =
    state.writtenBlocks->WrittenBlocks.rollBack(
      ~to=committedProgress->Array.filter(({chainId}) => bounds.chainIds->Array.includes(chainId)),
    )
  state->resetEntityTables
  state.effectState->EffectState.resetForRollback
  state.loadManager = LoadManager.make()

  // Called by handlers whose changes the rollback discards.
  state.deliveries.queued = []
}

// The deliveries the handlers called, each under its block's checkpoint, at
// its place among that checkpoint's, in call order.
let stageDeliveries = (state: t, ~batch: Batch.t) => {
  let countByCheckpoint = Map.make()
  let staged = state.deliveries.queued->Array.map((queued): Persistence.delivery => {
    let checkpointId = batch->Batch.checkpointIdOf(~chainId=queued.chainId, ~block=queued.block)
    let key = `${queued.chainId->ChainId.toString}.${checkpointId->BigInt.toString}`
    let index = countByCheckpoint->Map.get(key)->Option.getOr(0)
    countByCheckpoint->Map.set(key, index + 1)
    {
      chainId: queued.chainId,
      checkpointId,
      index,
      effectId: queued.effectId,
      isRollbackBoundary: queued.isRollbackBoundary,
      input: queued.inputJson,
    }
  })
  state.deliveries.queued = []
  state.stagedDeliveries->Array.pushMany(staged)
  staged
}

// The staged deliveries the committed frontier now covers.
let takeCommittedDeliveries = (state: t) => {
  let committed = []
  let kept = []
  state.stagedDeliveries->Array.forEach(delivery =>
    switch state.committedFrontier->Frontier.find(delivery.chainId) {
    | Some(checkpointId) if delivery.checkpointId <= checkpointId => committed->Array.push(delivery)
    | _ => kept->Array.push(delivery)
    }
  )
  state.stagedDeliveries = kept
  committed
}
