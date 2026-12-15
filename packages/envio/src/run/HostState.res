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
}

// What JavaScript keeps of a chain: what turns built items back into what a
// handler receives, the chain's logger and its in-memory entity partition.
// Its fetching parts and where it got to live in the Rust indexer.
type chain = {
  logger: Logger.t,
  // The chain's registrations, by the index built items carry.
  itemContext: StoredItems.context,
  // In-memory tables for the entities whose rows belong to a single chain.
  // Empty in the default cross-chain mode.
  mutable entities: EntityTables.t,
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

// A batch whose handlers ran and whose write has not committed: what it holds
// in memory until then.
type unwrittenBatch = {
  totalBatchSize: int,
  // Kept only for its raw events, when the config stores them.
  items: array<Internal.item>,
}

// A test's look at each storage call before it is made (`Before`) and once it
// is (`After`). A fault answered to `Before` replaces the call.
type storageCallHook = Runtime.storageCall => promise<option<(Runtime.storageFault, string)>>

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

type t = {
  config: Config.t,
  logger: Logger.t,
  clock: Clock.t,
  storage: Persistence.storage,
  // Processing waits for writes once the store holds this many changes.
  inMemoryObjectsTarget: float,
  chains: dict<chain>,
  // Fetching, batching, rollback and the run's phases, in Rust. Asks what it
  // needs through `dispatch`, which RuntimeHost wires before `startRuntime`.
  runtime: Runtime.t,
  dispatch: ref<Runtime.request => unit>,
  // Builds every chain in Rust and starts its loops. None once started.
  mutable startRuntime: option<unit => unit>,
  // --- In-memory store: entity/effect tables and the pending-write queue. ---
  // Cross-chain entities only; each chain holds its own partition for the
  // per-chain ones.
  mutable entities: EntityTables.t,
  effectState: EffectState.t,
  // The effect cache tables the storage holds, by table name, each with the
  // row count read at startup plus what this process has written since.
  storedEffectCaches: dict<Persistence.effectCacheRecord>,
  // Taken by the next batch to run, which may be processed well before the
  // write that carries the rollback's diff.
  mutable rollbackForHandlers: option<rollbackForHandlers>,
  // Last block of each chain whose changes are in the db, as the last write
  // Rust committed left it: what an in-memory change is compared against to
  // tell whether it is written.
  mutable writtenBlocks: WrittenBlocks.t,
  // Oldest first. Rust writes them in the order their handlers ran.
  mutable unwrittenBatches: array<unwrittenBatch>,
  // Loads parked on their retry timer after losing the connection. Until the
  // clock fires it, such a load does nothing.
  mutable waitingOnDatabase: int,
  // Processing waiting for capacity, woken whenever some may have freed: a
  // write taking batches or committing.
  mutable capacityWaiters: array<unit => unit>,
  storageCallHook: option<storageCallHook>,
  loadManager: LoadManager.t,
  // The single fatal-error handler.
  onError: ErrorHandling.t => unit,
  // Invoked once when the indexer catches up and would otherwise exit the
  // process. `None` keeps the production behavior (exit the process); the
  // in-process test runner injects a callback that resolves its run promise
  // instead, so a caught-up run doesn't kill the test process.
  onExit: option<unit => unit>,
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
  // A batch's handlers are running. They run on after a stop, until their
  // work settles.
  mutable isRunningHandlers: bool,
  // None off the simulate path.
  simulateDeadInputTracker: option<SimulateDeadInputTracker.t>,
  // --- Metric counters, rendered by Rust at scrape time. ---
  mutable preloadSeconds: float,
  mutable processingSeconds: float,
  mutable processingStalledOnStorageWriteSeconds: float,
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
  // What Rust builds each chain from, and the sources JavaScript made for it.
  ~registrations: Core.compiledRegistrations,
  ~startChains: array<Runtime.startChain>=[],
  ~hostSources: array<(ChainId.t, Runtime.chainSource)>=[],
  ~sourceTiming: Runtime.nativeTiming={},
  ~targetBufferSize=config.env.indexingMaxBufferSize,
  ~inMemoryObjectsTarget=config.env.inMemoryObjectsTarget->Int.toFloat,
  ~holdRealtime=false,
  ~writtenBlocks=WrittenBlocks.make(),
  ~storedEffectCaches=Dict.make(),
  ~isDevelopmentMode=false,
  ~shouldUseTui=false,
  ~exitAfterFirstEventBlock=false,
  ~onError: ErrorHandling.t => unit,
  ~onExit=?,
  ~onArrivedAtHead=?,
  ~clock=Clock.real,
  ~effectRetries=true,
  ~effectCallRecorder=?,
  ~storageCallHook=?,
) => {
  let dispatch = ref((_: Runtime.request) => ())
  let chainsById = Dict.make()
  chains->Array.forEach((chain: chain) => {
    chainsById->ChainId.Dict.set(chain.itemContext.chainId, chain)
  })
  let startRuntime = () =>
    indexer->Runtime.start(
      ~config={
        targetBufferSize: targetBufferSize->Int.toFloat,
        batchSize: config.batchSize,
        exitAfterFirstEventBlock,
        holdRealtime,
        keepProcessAlive: isDevelopmentMode || shouldUseTui,
        shouldRollbackOnReorg: config.shouldRollbackOnReorg,
        maxAddrInPartition: config.maxAddrInPartition,
        clientFilterAddressThreshold: config.clientFilterAddressThreshold,
        reorgThresholdReadyTolerance: config.reorgThresholdReadyTolerance,
        sourceTiming,
        interceptStorage: storageCallHook->Option.isSome,
      },
      ~registrations,
      ~chains=startChains,
      ~hostSourcedChainIds=config->Runtime.hostSourcedChainIds,
      ~hostSources,
      ~logger,
      ~clock,
      ~dispatch=request => dispatch.contents(request),
    )
  {
    config,
    logger,
    clock,
    storage,
    inMemoryObjectsTarget,
    chains: chainsById,
    runtime: indexer,
    dispatch,
    startRuntime: Some(startRuntime),
    entities: EntityTables.make(config.userEntities->EntityTables.crossChain),
    effectState: EffectState.make(~clock, ()),
    storedEffectCaches,
    rollbackForHandlers: None,
    writtenBlocks,
    unwrittenBatches: [],
    waitingOnDatabase: 0,
    capacityWaiters: [],
    storageCallHook,
    loadManager: LoadManager.make(),
    onError,
    onExit,
    onArrivedAtHead,
    isStopped: false,
    effectRetries,
    effectCallRecorder,
    isRunningHandlers: false,
    simulateDeadInputTracker: SimulateDeadInputTracker.makeFromConfig(config),
    preloadSeconds: 0.,
    processingSeconds: 0.,
    processingStalledOnStorageWriteSeconds: 0.,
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
  ~isDevelopmentMode=false,
  ~shouldUseTui=false,
  ~exitAfterFirstEventBlock=false,
  ~sourceTiming=?,
  ~targetBufferSize=config.env.indexingMaxBufferSize,
  ~inMemoryObjectsTarget=?,
  // A process driving part of a split run waits for its supervisor before
  // entering the reorg threshold or switching to realtime.
  ~holdRealtime=false,
  ~onError,
  ~onExit=?,
  ~onArrivedAtHead=?,
  ~effectRetries=?,
  ~effectCallRecorder=?,
  ~storageCallHook=?,
) => {
  let clock =
    sourceTiming->Option.flatMap((timing: Runtime.timing) => timing.clock)->Option.getOr(Clock.real)
  let chains = []
  let startChains = []
  let hostSources = []
  indexer
  ->Indexer.chains
  ->Array.forEach(({id: chainId, startBlock}) => {
    let chainConfig = config.chainMap->ChainMap.get(Config.getChain(config, ~chainId))
    let logger = logger->Logger.withChainId(chainId)
    let {
      onEventRegistrations,
      onBlockRegistrations,
      onTransactionRegistrations,
      onRollbackHandlers,
    } =
      registrations->HandlerRegister.chainOf(~chainId)
    chains
    ->Array.push({
      logger,
      itemContext: {
        chainId,
        ecosystem: chainConfig.ecosystem,
        onEventRegistrations,
        onBlockRegistrations,
        onTransactionRegistrations,
      },
      entities: EntityTables.make(config.userEntities->EntityTables.perChain),
      onRollbackHandlers,
    })
    ->ignore
    startChains->Array.push({Runtime.chainId, boundFieldsJson: logger.boundFieldsJson})->ignore
    chainConfig
    ->Runtime.hostSourcesOf(~chainStartBlock=startBlock, ~addressStore=() =>
      indexer->Runtime.addressStore(chainId)
    )
    ->Runtime.chainSourcesOf(
      ~clock,
      ~resolveSelection=JsSource.resolveSelectionOf(
        ~onEventRegistrations,
        ~onBlockRegistrations,
        ~onTransactionRegistrations,
      ),
    )
    ->Array.forEach(source => hostSources->Array.push((chainId, source))->ignore)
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
    ~hostSources,
    ~sourceTiming=?sourceTiming->Option.map(Runtime.nativeTimingOf),
    ~targetBufferSize,
    ~inMemoryObjectsTarget?,
    ~holdRealtime,
    ~effectRetries?,
    ~effectCallRecorder?,
    ~storageCallHook?,
    ~writtenBlocks=indexer
    ->Indexer.chains
    ->Array.map(chain => (chain.id, chain.progressBlockNumber))
    ->WrittenBlocks.fromEntries,
    ~storedEffectCaches,
    ~isDevelopmentMode,
    ~shouldUseTui,
    ~exitAfterFirstEventBlock,
    ~onError,
    ~onExit?,
    ~onArrivedAtHead?,
    ~clock,
  )
  storedEffectCaches->Utils.Dict.forEach(({effectName, count, scope}) => {
    state.effectState->EffectState.setUnregisteredCacheCount(~effectName, ~scope, ~count)
  })
  state
}

// Resolve and clear everyone waiting on capacity so they can re-evaluate.
let wakeCapacityWaiters = (state: t) => {
  let waiters = state.capacityWaiters
  state.capacityWaiters = []
  waiters->Array.forEach(resolve => resolve())
}

// The single fatal-error handler. Stops every loop before reporting, and only
// reports the first error so redundant handlers (eg an error caught in two
// nested scopes) don't double-report. A commit no longer comes, so nothing
// waits on one.
let errorExit = (state: t, errHandler) =>
  if !state.isStopped {
    state.isStopped = true
    state.runtime->Runtime.stop
    state->wakeCapacityWaiters
    state.onError(errHandler)
  }

let unexpectedErrorMsg = "Indexer has failed with an unexpected error"

// Halt the loops without reporting an error, eg to hand the shared db over to a
// resumed indexer in tests.
let stop = (state: t) => {
  state.isStopped = true
  state.runtime->Runtime.stop
  state->wakeCapacityWaiters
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
let inMemoryObjectsTarget = (state: t) => state.inMemoryObjectsTarget
let storage = (state: t) => state.storage
let entities = (state: t) => state.entities
let runtime = (state: t) => state.runtime
let chains = (state: t) => state.chains
let chainIds = (state: t) =>
  state.chains->Dict.valuesToArray->Array.map(chain => chain.itemContext.chainId)

// Every in-memory entity table across all scopes, cross-chain first. The size,
// drop and flush passes walk the whole store this way instead of assuming a
// single partition.
let eachEntityTable = (
  state: t,
  fn: (
    ~entityConfig: Internal.entityConfig,
    ~scope: Internal.chainScope,
    ~table: InMemoryTable.Entity.t,
  ) => unit,
) => {
  state.config.userEntities->Array.forEach(entityConfig =>
    if entityConfig.crossChain {
      fn(
        ~entityConfig,
        ~scope=Internal.CrossChain,
        ~table=state.entities->EntityTables.get(~entityName=entityConfig.name),
      )
    } else {
      state.chains->Utils.Dict.forEach(chain => {
        fn(
          ~entityConfig,
          ~scope=Internal.Chain(chain.itemContext.chainId),
          ~table=chain.entities->EntityTables.get(~entityName=entityConfig.name),
        )
      })
    }
  )
}
let effectState = (state: t) => state.effectState
let storedEffectCaches = (state: t) => state.storedEffectCaches
let writtenBlocks = (state: t) => state.writtenBlocks
let unwrittenBatches = (state: t) => state.unwrittenBatches
let storageCallHook = (state: t) => state.storageCallHook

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
let isRunningHandlers = (state: t) => state.isRunningHandlers
let setRunningHandlers = (state: t, isRunningHandlers) =>
  state.isRunningHandlers = isRunningHandlers
let simulateDeadInputTracker = (state: t) => state.simulateDeadInputTracker

// What only JavaScript counts, cumulative since the process started: what it
// answers when Rust asks for a scrape, or a worker reports to its supervisor.
let hostCounters = (state: t): HostCounters.t => {
  preloadSeconds: state.preloadSeconds,
  processingSeconds: state.processingSeconds,
  processingStalledOnStorageWriteSeconds: state.processingStalledOnStorageWriteSeconds,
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

// The snapshot a split run's worker hands its supervisor, opaque to both.
let metricsSnapshot = (state: t) =>
  state.runtime->Indexer.metricsSnapshot({
    counters: state->hostCounters,
    runtime: NodeRuntime.sample(),
  })

// What a split run's worker reports to its supervisor.
let workerReport = (state: t) => Worker.Snapshot({
  snapshot: state->metricsSnapshot,
  hasArrivedAtHead: state.runtime->Indexer.hasArrivedAtHead,
})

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

let recordHandlerDuration = (stat: handlerStat, ~duration) => {
  stat.processingSeconds = stat.processingSeconds +. duration
  stat.processingCount = stat.processingCount +. 1.
}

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

let recordStalledOnStorageWrite = (state: t, ~seconds) =>
  state.processingStalledOnStorageWriteSeconds =
    state.processingStalledOnStorageWriteSeconds +. seconds

// --- Store domain operations. ---

// Holds a batch whose handlers ran until Rust writes it.
let queueUnwrittenBatch = (state: t, batch: unwrittenBatch) =>
  state.unwrittenBatches->Array.push(batch)->ignore

// The oldest `count` unwritten batches, which the write being staged takes.
// They stop counting against capacity there: their changes stay in memory,
// counted, until the write commits them.
let takeUnwrittenBatches = (state: t, ~count) => {
  let taken = state.unwrittenBatches->Array.slice(~start=0, ~end=count)
  state.unwrittenBatches = state.unwrittenBatches->Array.slice(~start=count)
  taken
}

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

// A write committed the `count` oldest unwritten batches, leaving storage
// holding `writtenBlocks`. Written rows leave the store only once the
// transaction that holds them has committed; rows staged while the write was
// in flight belong to later blocks, so this can't drop one unwritten.
let markCommitted = (state: t, ~writtenBlocks) => {
  state.writtenBlocks = writtenBlocks
}

// Reset the in-memory tables for the rollback diff that the next write
// commits, at the block the rollback left each chain it moved on.
let resetForRollback = (state: t, ~diffBlocks: array<Runtime.chainBlock>) => {
  state.writtenBlocks = state.writtenBlocks->WrittenBlocks.rollBack(~to=diffBlocks)
  let perChainEntities = state.config.userEntities->EntityTables.perChain
  state.entities = EntityTables.make(state.config.userEntities->EntityTables.crossChain)
  // Rollback discards every uncommitted change, so each chain's partition is
  // rebuilt from scratch alongside the cross-chain one.
  state.chains->Utils.Dict.forEach(chain => chain.entities = EntityTables.make(perChainEntities))
  state.effectState->EffectState.resetForRollback
}

let waitingOnDatabase = (state: t) => state.waitingOnDatabase
let waitForDatabase = async (state: t, wait) => {
  state.waitingOnDatabase = state.waitingOnDatabase + 1
  switch await wait {
  | () => state.waitingOnDatabase = state.waitingOnDatabase - 1
  | exception exn =>
    state.waitingOnDatabase = state.waitingOnDatabase - 1
    throw(exn)
  }
}

let addCapacityWaiter = (state: t, resolve) => state.capacityWaiters->Array.push(resolve)->ignore
