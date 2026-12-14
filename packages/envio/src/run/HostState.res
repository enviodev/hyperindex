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

type storageWriteStat = {
  storage: string,
  mutable seconds: float,
  mutable count: int,
}

type historyPruneStat = {
  mutable seconds: float,
  mutable count: int,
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
  // What storage held to send when the run started, per effect name.
  pendingDeliveriesAtStart: array<StorageClient.pendingDeliveriesOfEffect>,
  mutable rollback: option<Persistence.rollback>,
  // Taken by the next batch to run, which may be processed well before the
  // write that takes `rollback`.
  mutable rollbackForHandlers: option<rollbackForHandlers>,
  // Last checkpoint each chain has persisted to the db. The next write numbers
  // its checkpoints from here.
  mutable committedFrontier: Frontier.t,
  // Last block of each chain whose changes are in the db: what an in-memory
  // change is compared against to tell whether it is written.
  mutable writtenBlocks: WrittenBlocks.t,
  // Processed but unwritten. The cycle drains them, splitting each write at a
  // change in the history policy so it never mixes history-saving modes.
  mutable processedBatches: array<Batch.t>,
  // The single in-flight write loop, None when idle.
  mutable writeFiber: option<promise<unit>>,
  // Set once a write throws, to stop the loop. The error itself goes to onError.
  mutable hasFailedWrite: bool,
  // Storage calls parked on their retry timer after losing the connection.
  // Until the clock fires it, such a call does nothing.
  mutable waitingOnDatabase: int,
  // Resolved after every commit so capacity/flush waiters can re-evaluate.
  mutable commitWaiters: array<unit => unit>,
  // Latest metadata staged per chain; used to skip unchanged restages.
  mutable chainMeta: dict<InternalTable.Chains.metaFields>,
  // Set on a real change. Folded into a batch write, else flushed on the throttle.
  mutable chainMetaDirty: bool,
  // Throttles metadata-only writes when no batches flow.
  chainMetaThrottler: Throttler.t,
  targetBufferSize: int,
  indexerStartTime: Date.t,
  // Monotonic peer of indexerStartTime, on the run's clock. Elapsed run time is
  // derived from this so an NTP correction can't move it out of step with the
  // clock-based counters that get divided by it.
  indexerStartTimeRef: Clock.timeRef,
  // When an entity's history was last pruned. No key = never pruned yet,
  // which counts as overdue.
  lastPrunedAtMillis: dict<float>,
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
  // Whether a delivery a handler calls is saved and sent. Off for the test
  // indexer, which only lists the call.
  runsDeliveries: bool,
  // Every effect the handler files created: the delivery loop registers them
  // and sends the deliveries of those with mode "durableDeliveryAfterCommit".
  effects: array<Internal.effect>,
  deliveries: Delivery.t,
  // A batch's handlers are running. They run on after a stop, until their
  // work settles.
  mutable isRunningHandlers: bool,
  // None off the simulate path.
  simulateDeadInputTracker: option<SimulateDeadInputTracker.t>,
  // --- Metric counters, rendered by Metrics at scrape time. ---
  mutable preloadSeconds: float,
  mutable processingSeconds: float,
  mutable processingStalledOnStorageWriteSeconds: float,
  // One stat per contract/event metric series. Per-chain event configs share a
  // series, so the by-config map only spares a run from building the key.
  handlerStatBySeries: dict<handlerStat>,
  handlerStatByEventConfig: Utils.Map.t<Internal.eventConfig, handlerStat>,
  storageLoadStats: dict<storageLoadStat>,
  storageWriteStats: dict<storageWriteStat>,
  historyPruneStats: dict<historyPruneStat>,
}

let make = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~indexer: Runtime.t,
  ~chains: array<chain>,
  // What Rust builds each chain from, and the sources JavaScript made for it.
  ~startChains: array<Runtime.startChain>=[],
  ~hostSources: array<(ChainId.t, Runtime.chainSource)>=[],
  ~sourceTiming: Runtime.nativeTiming={},
  ~targetBufferSize=config.env.indexingMaxBufferSize,
  ~inMemoryObjectsTarget=config.env.inMemoryObjectsTarget->Int.toFloat,
  ~holdRealtime=false,
  ~committedFrontier=Frontier.empty(),
  ~writtenBlocks=WrittenBlocks.make(),
  ~storedEffectCaches=Dict.make(),
  ~pendingDeliveriesAtStart=[],
  ~isDevelopmentMode=false,
  ~shouldUseTui=false,
  ~exitAfterFirstEventBlock=false,
  ~onError: ErrorHandling.t => unit,
  ~onExit=?,
  ~onArrivedAtHead=?,
  ~clock=Clock.real,
  ~effectRetries=true,
  ~effectCallRecorder=?,
  ~runsDeliveries=true,
  ~effects=[],
) => {
  let chainMetaThrottler = {
    let intervalMillis = config.env.throttle.chainMetadataIntervalMillis
    Throttler.make(
      ~clock,
      ~intervalMillis,
      ~logger=logger->Logger.withFields({
        "context": "Throttler for chain metadata writes",
        "intervalMillis": intervalMillis,
      }),
    )
  }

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
      },
      ~chains=startChains,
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
    pendingDeliveriesAtStart,
    rollback: None,
    rollbackForHandlers: None,
    committedFrontier,
    writtenBlocks,
    processedBatches: [],
    writeFiber: None,
    hasFailedWrite: false,
    waitingOnDatabase: 0,
    commitWaiters: [],
    chainMeta: Dict.make(),
    chainMetaDirty: false,
    chainMetaThrottler,
    targetBufferSize,
    indexerStartTime: Date.make(),
    indexerStartTimeRef: clock->Clock.readTimeRef,
    lastPrunedAtMillis: Dict.make(),
    loadManager: LoadManager.make(),
    onError,
    onExit,
    onArrivedAtHead,
    isStopped: false,
    effectRetries,
    effectCallRecorder,
    runsDeliveries,
    effects,
    deliveries: Delivery.make(),
    isRunningHandlers: false,
    simulateDeadInputTracker: SimulateDeadInputTracker.makeFromConfig(config),
    preloadSeconds: 0.,
    processingSeconds: 0.,
    processingStalledOnStorageWriteSeconds: 0.,
    handlerStatBySeries: Dict.make(),
    handlerStatByEventConfig: Utils.Map.make(),
    storageLoadStats: Dict.make(),
    storageWriteStats: Dict.make(),
    historyPruneStats: Dict.make(),
  }
}

let makeFromDbState = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~indexer: Indexer.t,
  ~registrationsByChainId,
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
  ~runsDeliveries=?,
  ~effects=?,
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
    }: HandlerRegister.chainRegistrations =
      registrationsByChainId
      ->Utils.Dict.dangerouslyGetNonOption(chainId->ChainId.toString)
      ->Option.getOr({
        HandlerRegister.onEventRegistrations: [],
        onBlockRegistrations: [],
        onTransactionRegistrations: [],
        onRollbackHandlers: [],
      })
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
    startChains
    ->Array.push(
      chainConfig->Runtime.startChainOf(
        ~onEventRegistrations,
        ~onBlockRegistrations,
        ~onTransactionRegistrations,
        ~maxAddressesPerRequest=config.maxAddrInPartition,
        ~logger,
      ),
    )
    ->ignore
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
    ~chains,
    ~startChains,
    ~hostSources,
    ~sourceTiming=?sourceTiming->Option.map(Runtime.nativeTimingOf),
    ~targetBufferSize,
    ~inMemoryObjectsTarget?,
    ~holdRealtime,
    ~effectRetries?,
    ~effectCallRecorder?,
    ~runsDeliveries?,
    ~effects?,
    ~committedFrontier=indexer->Indexer.committedFrontier,
    ~writtenBlocks=indexer
    ->Indexer.chains
    ->Array.map(chain => (chain.id, chain.progressBlockNumber))
    ->WrittenBlocks.fromEntries,
    ~storedEffectCaches,
    ~pendingDeliveriesAtStart=indexer->Indexer.pendingDeliveries,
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

// Halt the loops without reporting an error, eg to hand the shared db over to a
// resumed indexer in tests.
let stop = (state: t) => {
  state.isStopped = true
  state.runtime->Runtime.stop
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

// A chain that can't roll back tracks no safe checkpoint: everything it
// committed is safe.
let getSafeCheckpointIdByChain = (state: t) =>
  state.runtime
  ->Runtime.safeCheckpoints
  ->Array.map(({chainId, isTracked, checkpointId}) => (
    chainId,
    isTracked
      ? checkpointId
      : Some(
          state.config.checkpointSequence->CheckpointSequence.position(
            state.committedFrontier,
            ~chainId,
          ),
        ),
  ))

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
let committedFrontier = (state: t) => state.committedFrontier
let writtenBlocks = (state: t) => state.writtenBlocks

let processedBatches = (state: t) => state.processedBatches
let writeFiber = (state: t) => state.writeFiber
let hasFailedWrite = (state: t) => state.hasFailedWrite
let chainMetaDirty = (state: t) => state.chainMetaDirty
let chainMetaThrottler = (state: t) => state.chainMetaThrottler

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
let effects = (state: t) => state.effects
let deliveries = (state: t) => state.deliveries

let queueDelivery = (state: t, queued: Delivery.queued) =>
  if state.runsDeliveries {
    state.deliveries.queued->Array.push(queued)->ignore
  }

// The queued deliveries of the blocks a write takes, each with the checkpoint
// it is saved under and its place among that checkpoint's, in call order.
// Those of later blocks stay queued for the write that takes them.
let takeDeliveriesFor = (state: t, ~checkpoints: WriteCheckpoints.t) => {
  let taken = []
  let kept = []
  let countByCheckpoint = Map.make()
  state.deliveries.queued->Array.forEach(queued =>
    switch checkpoints->WriteCheckpoints.findIdOf(
      ~scope=Chain(queued.chainId),
      ~chainId=queued.chainId,
      ~block=queued.block,
    ) {
    | Some(checkpointId) =>
      let key = `${queued.chainId->ChainId.toString}.${checkpointId->BigInt.toString}`
      let index = countByCheckpoint->Map.get(key)->Option.getOr(0)
      countByCheckpoint->Map.set(key, index + 1)
      taken->Array.push((queued, checkpointId, index))->ignore
    | None => kept->Array.push(queued)->ignore
    }
  )
  state.deliveries.queued = kept
  taken
}
let isRunningHandlers = (state: t) => state.isRunningHandlers
let setRunningHandlers = (state: t, isRunningHandlers) =>
  state.isRunningHandlers = isRunningHandlers
let lastPrunedAtMillis = (state: t) => state.lastPrunedAtMillis
let simulateDeadInputTracker = (state: t) => state.simulateDeadInputTracker

// Read-only snapshot of every metric; the single window into the mutable
// counters for the /metrics endpoint, the TUI and the console API.
let toMetrics = (state: t): Metrics.t => {
  let runtimeMetrics = state.runtime->Runtime.metrics
  let historyPrunes = []
  state.historyPruneStats->Utils.Dict.forEachWithKey((s, entityName) =>
    historyPrunes->Array.push({
      Metrics.entity: entityName,
      seconds: s.seconds,
      count: s.count,
    })
  )
  {
    startTime: state.indexerStartTime,
    metricTime: Date.make(),
    elapsedSeconds: state.clock->Clock.secondsSince(state.indexerStartTimeRef),
    targetBufferSize: state.targetBufferSize,
    isInReorgThreshold: runtimeMetrics.isInReorgThreshold,
    hasArrivedAtHead: runtimeMetrics.hasArrivedAtHead,
    rollbackEnabled: state.config.shouldRollbackOnReorg,
    maxBatchSize: state.config.batchSize,
    preloadSeconds: state.preloadSeconds,
    processingSeconds: state.processingSeconds,
    processingStalledOnFetchSeconds: runtimeMetrics.processingStalledOnFetchSeconds,
    processingStalledOnStorageWriteSeconds: state.processingStalledOnStorageWriteSeconds,
    rollbackSeconds: runtimeMetrics.rollbackSeconds,
    rollbackCount: runtimeMetrics.rollbackCount,
    rollbackEventsCount: runtimeMetrics.rollbackEventsCount,
    chains: runtimeMetrics.chains->Array.map((chain): Metrics.chainMetrics => {
      let readyAt = chain.readyAt
      {
        chainId: chain.chainId,
        poweredByHyperSync: chain.poweredByHyperSync,
        firstEventBlockNumber: chain.firstEventBlockNumber,
        latestProcessedBlock: chain.committedProgressBlockNumber === -1
          ? None
          : Some(chain.committedProgressBlockNumber),
        timestampCaughtUpToHeadOrEndblock: readyAt->Option.map(Date.fromTime),
        numEventsProcessed: chain.numEventsProcessed,
        latestFetchedBlockNumber: Pervasives.max(chain.bufferBlockNumber, 0),
        knownHeight: chain.knownHeight,
        startBlock: chain.startBlock,
        endBlock: chain.endBlock,
        numAddresses: chain.numAddresses,
        addressesByContract: chain.addressesByContract,
        isReady: readyAt->Option.isSome,
        sourceBlockNumber: chain.sourceBlockNumber,
        progressBlockNumber: chain.committedProgressBlockNumber,
        progressLatencyMs: chain.progressLatencyMs,
        progressBlockTime: chain.committedProgressBlockTime,
        concurrency: chain.inFlightCount,
        partitionsCount: chain.partitionsCount,
        bufferSize: chain.bufferRowCount,
        bufferBytes: chain.bufferBytes,
        addressStoreBytes: chain.addressStoreBytes,
        bufferBlockNumber: chain.bufferBlockNumber,
        idleSeconds: chain.idleSeconds,
        waitingForNewBlockSeconds: chain.waitingForNewBlockSeconds,
        queryingSeconds: chain.queryingSeconds,
        blockRangeFetchSeconds: chain.blockRangeFetchSeconds,
        parseSeconds: chain.parseSeconds,
        blockRangeFetchCount: chain.blockRangeFetchCount,
        blockRangeFetchedEvents: chain.blockRangeFetchedEvents,
        blockRangeFetchedBlocks: chain.blockRangeFetchedBlocks,
        reorgCount: chain.reorgCount,
        reorgDetectedBlock: chain.reorgDetectedBlock,
        rollbackTargetBlock: chain.rollbackTargetBlock,
        rateLimitTimeMs: chain.rateLimitTimeMs,
        rateLimitResetInMs: chain.rateLimitResetInMs,
      }
    }),
    handlers: state.handlerStatBySeries
    ->Dict.valuesToArray
    ->Array.map(s => {
      Metrics.contract: s.contract,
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
      Metrics.operation: s.operation,
      storage: s.storage,
      seconds: s.seconds,
      secondsTotal: s.secondsTotal,
      count: s.count,
      whereSize: s.whereSize,
      size: s.size,
    }),
    storageWrites: state.storageWriteStats
    ->Dict.valuesToArray
    ->Array.map(s => {
      Metrics.storage: s.storage,
      seconds: s.seconds,
      count: s.count,
    }),
    historyPrunes,
    sourceRequests: runtimeMetrics.sourceRequests,
    sourceHeights: runtimeMetrics.sourceHeights,
    sourceHeightStreams: runtimeMetrics.sourceHeightStreams,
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

let recordStorageWrite = (state: t, ~storage, ~timeSeconds) => {
  let stat = switch state.storageWriteStats->Utils.Dict.dangerouslyGetNonOption(storage) {
  | Some(stat) => stat
  | None =>
    let stat: storageWriteStat = {storage, seconds: 0., count: 0}
    state.storageWriteStats->Dict.set(storage, stat)
    stat
  }
  stat.seconds = stat.seconds +. timeSeconds
  stat.count = stat.count + 1
}

let recordHistoryPrune = (state: t, ~entityName, ~timeSeconds) => {
  let stat = switch state.historyPruneStats->Utils.Dict.dangerouslyGetNonOption(entityName) {
  | Some(stat) => stat
  | None =>
    let stat: historyPruneStat = {seconds: 0., count: 0}
    state.historyPruneStats->Dict.set(entityName, stat)
    stat
  }
  stat.seconds = stat.seconds +. timeSeconds
  stat.count = stat.count + 1
}

let recordStalledOnStorageWrite = (state: t, ~seconds) =>
  state.processingStalledOnStorageWriteSeconds =
    state.processingStalledOnStorageWriteSeconds +. seconds

// --- Store domain operations. ---

// Queue a processed batch for writing.
let queueProcessedBatch = (state: t, ~batch: Batch.t) =>
  state.processedBatches->Array.push(batch)->ignore

// Take the leading run of queued batches sharing a history policy as one merged
// batch, leaving the rest queued for the next write. Caller guarantees the queue
// is non-empty.
let drainBatchRun = (state: t): Batch.t => {
  let all = state.processedBatches
  let history = (all->Array.getUnsafe(0)).history

  let rest = []
  let progressedChainsById = Dict.make()
  let totalBatchSize = ref(0)
  let items = []
  let checkpointChainIds = []
  let checkpointBlockNumbers = []
  let checkpointBlockHashes = []
  let checkpointEventsProcessed = []
  let registeredAddresses = []
  all->Array.forEach(batch => {
    // Once one batch lands in rest, all later ones follow it, preserving order.
    if rest->Utils.Array.isEmpty && batch.history == history {
      batch.progressedChainsById->Utils.Dict.forEachWithKey((chainAfterBatch, key) =>
        progressedChainsById->Dict.set(key, chainAfterBatch)
      )
      totalBatchSize := totalBatchSize.contents + batch.totalBatchSize
      items->Array.pushMany(batch.items)
      checkpointChainIds->Array.pushMany(batch.checkpointChainIds)
      checkpointBlockNumbers->Array.pushMany(batch.checkpointBlockNumbers)
      checkpointBlockHashes->Array.pushMany(batch.checkpointBlockHashes)
      checkpointEventsProcessed->Array.pushMany(batch.checkpointEventsProcessed)
      registeredAddresses->Array.pushMany(batch.registeredAddresses)
    } else {
      rest->Array.push(batch)
    }
  })
  state.processedBatches = rest

  {
    totalBatchSize: totalBatchSize.contents,
    items,
    progressedChainsById,
    history,
    checkpointChainIds,
    checkpointBlockNumbers,
    checkpointBlockHashes,
    checkpointEventsProcessed,
    registeredAddresses,
    // Read already: a run is drained from batches that were processed.
  }
}

let pendingRollback = (state: t): option<Persistence.rollback> => state.rollback

// Take the pending rollback diff to write, clearing it from the store.
let takeRollback = (state: t): option<Persistence.rollback> => {
  let rollback = state.rollback
  state.rollback = None
  rollback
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

// Advance the committed (durably persisted) frontier and written blocks after a
// successful write. Written rows leave the buffer only once the transaction
// that holds them has committed. A failed write keeps them, and re-inserting a
// row the database already has is a no-op. Rows staged while the write was in
// flight belong to later blocks, so this can't drop one unwritten.
let markCommitted = (state: t, ~checkpoints: WriteCheckpoints.t) => {
  state.committedFrontier = Frontier.mergeMax(
    state.committedFrontier,
    checkpoints->WriteCheckpoints.frontier,
  )
  state.writtenBlocks = WrittenBlocks.mergeMax(
    state.writtenBlocks,
    checkpoints->WriteCheckpoints.writtenBlocks,
  )
}

// Reset the in-memory tables and arm the rollback diff that the next write
// commits, at the block the rollback left each chain it moved on. The write
// numbers the diff's checkpoints from the committed frontier, so a rollback
// that supersedes an unwritten one takes over its ids along with its rows. A
// sibling the rollback leaves alone gets no diff row.
let beginRollbackDiff = (
  state: t,
  ~floors: RollbackFloors.t,
  ~progressedChains: array<InternalTable.Chains.progressedChain>,
  ~rolledBackAddresses,
  // Every chain's committed progress block after the rollback.
  ~committedProgress: array<Runtime.chainBlock>,
) => {
  let diffBlocks =
    floors.checkpointBounds.byChain
    ->Frontier.chainIds
    ->Array.map(chainId =>
      committedProgress->Array.find(chain => chain.chainId === chainId)->Option.getOrThrow
    )
  state.writtenBlocks = state.writtenBlocks->WrittenBlocks.rollBack(~to=diffBlocks)
  let perChainEntities = state.config.userEntities->EntityTables.perChain
  state.entities = EntityTables.make(state.config.userEntities->EntityTables.crossChain)
  // Rollback discards every uncommitted change, so each chain's partition is
  // rebuilt from scratch alongside the cross-chain one.
  state.chains->Utils.Dict.forEach(chain => chain.entities = EntityTables.make(perChainEntities))
  state.effectState->EffectState.resetForRollback

  // Called by handlers whose changes the rollback discards.
  state.deliveries.queued = []
  // The address store reports only what each rollback killed, and never
  // re-reports a registration it already tombstoned. A rollback that lands
  // before the previous one has been written must therefore carry the earlier
  // keys too, or their rows outlive every rollback that could delete them.
  let rolledBackAddresses = switch state.rollback {
  | Some({rolledBackAddresses: pending}) => pending->Array.concat(rolledBackAddresses)
  | None => rolledBackAddresses
  }
  // Same for the chains: this rollback recomputes progress from the checkpoints,
  // so a chain the pending diff already moved can land on exactly the block it
  // is now at and go unreported here. Its stored progress still needs
  // correcting, so the pending rows carry over: this rollback's row for a
  // chain wins, being the later reading of the same chain state.
  let progressedChains = switch state.rollback {
  | Some({progressedChains: pending}) =>
    let byChainId = Dict.make()
    pending->Array.forEach(chain => byChainId->ChainId.Dict.set(chain.chainId, chain))
    progressedChains->Array.forEach(chain => byChainId->ChainId.Dict.set(chain.chainId, chain))
    byChainId->Dict.valuesToArray
  | None => progressedChains
  }
  state.rollback = Some({
    diffBlocks,
    floors,
    progressedChains,
    rolledBackAddresses,
    cancelledAt: state.clock.wallTime(),
  })
}

// Stops the write loop and the indexer: the runtime asks nothing more of a run
// whose writes no longer land. Only the first failure is reported.
let recordWriteFailure = (state: t, exn) => {
  state.hasFailedWrite = true
  state->errorExit(
    exn->ErrorHandling.make(~logger=state.logger, ~msg="Failed writing batch to the database"),
  )
}

// Ends the write loop as a failure does, with nothing to report: whatever
// stopped the indexer has said why.
let abandonWrites = (state: t) => state.hasFailedWrite = true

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

let beginWriteFiber = (state: t, fiber) => state.writeFiber = Some(fiber)
let endWriteFiber = (state: t) => state.writeFiber = None

// Resolve and clear everyone waiting on a commit so they can re-evaluate.
let wakeCommitWaiters = (state: t) => {
  let waiters = state.commitWaiters
  state.commitWaiters = []
  waiters->Array.forEach(resolve => resolve())
}

let addCommitWaiter = (state: t, resolve) => state.commitWaiters->Array.push(resolve)->ignore

let metaFieldsEqual = (a: InternalTable.Chains.metaFields, b: InternalTable.Chains.metaFields) =>
  a.firstEventBlockNumber == b.firstEventBlockNumber &&
  a.latestFetchedBlockNumber == b.latestFetchedBlockNumber &&
  a.isHyperSync == b.isHyperSync &&
  // Date is boxed; compare epoch ms.
  a.timestampCaughtUpToHeadOrEndblock->Null.toOption->Option.map(Date.getTime) ==
    b.timestampCaughtUpToHeadOrEndblock->Null.toOption->Option.map(Date.getTime)

// Stage per-chain metadata, dirtying only on a real change so restages are no-ops.
let stageChainMeta = (state: t, chainsData: dict<InternalTable.Chains.metaFields>) =>
  chainsData->Utils.Dict.forEachWithKey((meta, chainId) => {
    let changed = switch state.chainMeta->Utils.Dict.dangerouslyGetNonOption(chainId) {
    | Some(prev) => !metaFieldsEqual(meta, prev)
    | None => true
    }
    if changed {
      state.chainMeta->Dict.set(chainId, meta)
      state.chainMetaDirty = true
    }
  })

// Take a snapshot of staged metadata to write, clearing the dirty flag. A restage
// during the in-flight write re-dirties it and is rewritten next iteration.
let takeChainMetaSnapshot = (state: t): option<dict<InternalTable.Chains.metaFields>> =>
  if state.chainMetaDirty {
    state.chainMetaDirty = false
    Some(state.chainMeta->Utils.Dict.shallowCopy)
  } else {
    None
  }
