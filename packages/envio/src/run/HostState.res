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
// handler receives, the chain's logger and its in-memory entity partition, and
// the handles of its Rust parts. Where the chain got to lives in the `Runtime`.
type chain = {
  logger: Logger.t,
  // The chain's registrations, by the index built items carry.
  itemContext: StoredItems.context,
  handles: Runtime.chainHandles,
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
  // needs through `dispatch`, which RuntimeHost wires when it starts.
  runtime: Runtime.t,
  dispatch: ref<Runtime.request => unit>,
  // --- In-memory store: entity/effect tables and the pending-write queue. ---
  // Cross-chain entities only; each chain holds its own partition for the
  // per-chain ones.
  mutable entities: EntityTables.t,
  effectState: EffectState.t,
  // The effect cache tables the storage holds, by table name, each with the
  // row count read at startup plus what this process has written since.
  storedEffectCaches: dict<Persistence.effectCacheRecord>,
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
  ~chains: array<(chain, Runtime.chain)>,
  ~isRealtime: bool,
  ~targetBufferSize=config.env.indexingMaxBufferSize,
  ~inMemoryObjectsTarget=config.env.inMemoryObjectsTarget->Int.toFloat,
  ~holdRealtime=false,
  ~committedFrontier=Frontier.empty(),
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
  let runtimeChainsById = Dict.make()
  chains->Array.forEach(((chain: chain, runtimeChain)) => {
    chainsById->ChainId.Dict.set(chain.itemContext.chainId, chain)
    runtimeChainsById->ChainId.Dict.set(chain.itemContext.chainId, (runtimeChain, chain.handles))
  })
  let runtime = Runtime.make(
    ~config={
      targetBufferSize: targetBufferSize->Int.toFloat,
      batchSize: config.batchSize,
      exitAfterFirstEventBlock,
      isRealtime,
      holdRealtime,
      keepProcessAlive: isDevelopmentMode || shouldUseTui,
      shouldRollbackOnReorg: config.shouldRollbackOnReorg,
    },
    ~chains=runtimeChainsById->Dict.valuesToArray,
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
    runtime,
    dispatch,
    entities: EntityTables.make(config.userEntities->EntityTables.crossChain),
    effectState: EffectState.make(~clock, ()),
    storedEffectCaches,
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

// Check if progress is past the reorg threshold (safe block).
// A chain is in reorg threshold once its progress passes the safe block,
// sourceBlockNumber - maxReorgDepth - 1. This matches the reorg checkpoints
// query in packages/cli/src/postgres/internal.rs. Part of a chain's starting
// state, see `makeChainFromDbState`.
let isProgressInReorgThreshold = (~progressBlockNumber, ~sourceBlockNumber, ~maxReorgDepth) => {
  maxReorgDepth > 0 &&
  sourceBlockNumber > 0 &&
  progressBlockNumber > sourceBlockNumber - maxReorgDepth - 1
}

// A chain resumed from storage, and what the runtime starts it from. The latter
// carries the packed addresses, so nothing keeps it past `Runtime.make`.
//
// The decisions here (start-block defaults, the density seed, the reorg
// checkpoints seeded into the buffer) are the chain's starting state, which
// moves to Rust with the "Rust decides a chain's starting state" handover.
let makeChainFromDbState = (
  chainConfig: Config.chain,
  ~resumedChainState: Persistence.initialChainState,
  ~reorgCheckpoints: array<Internal.reorgCheckpoint>,
  ~isInReorgThreshold,
  ~isRealtime,
  ~config: Config.t,
  // Passed rather than read off `config`, because a resume must use the mapping
  // storage holds: the ids stored rows carry, not the ids this config derives.
  ~contractMapping: ContractMapping.t,
  ~registrationsByChainId: HandlerRegister.registrationsByChainId,
  // The indexer's root logger; the chain's own adds its id.
  ~logger,
  ~sourceTiming=?,
): (chain, Runtime.chain) => {
  let logger = logger->Logger.withChainId(chainConfig.id)
  let startBlock = resumedChainState.startBlock
  let firstEventBlock = resumedChainState.firstEventBlockNumber
  let numEventsProcessed = resumedChainState.numEventsProcessed
  let progressBlockNumber =
    // Can be -1 when not set
    resumedChainState.progressBlockNumber >= 0
      ? resumedChainState.progressBlockNumber
      : startBlock - 1

  // Handler binding + `where`-derived fetch state, and onBlock registrations,
  // are already collected by `HandlerRegister.finishRegistration`, keyed by
  // chain - this just looks up this chain's slice.
  let {onEventRegistrations, onBlockRegistrations, onTransactionRegistrations, onRollbackHandlers} =
    registrationsByChainId
    ->Utils.Dict.dangerouslyGetNonOption(chainConfig.id->ChainId.toString)
    ->Option.getOr({
      onEventRegistrations: [],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
      onRollbackHandlers: [],
    })
  // A block handler without `_gte` counts its interval from the chain's start
  // block. Spelled out here because a source matching blocks to handlers needs
  // the origin, and the chain's start block is only resolved by now.
  let onBlockRegistrations = onBlockRegistrations->Array.map(reg => {
    ...reg,
    startBlock: Some(reg.startBlock->Option.getOr(startBlock)),
  })

  chainConfig.contracts->Array.forEach(contract => {
    switch contract.startBlock {
    // Against the resolved `startBlock`, which came from storage:
    // `chainConfig.startBlock` still says whatever config.yaml said.
    | Some(contractStartBlock) if contractStartBlock < startBlock =>
      JsError.throwWithMessage(
        `The start block for contract "${contract.name}" is less than the chain start block. This is not supported yet.`,
      )
    | _ => ()
    }
  })

  let handles = Runtime.makeChain(
    ~chainConfig,
    ~config,
    ~contractMapping,
    ~onEventRegistrations,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
    ~logger,
    ~isRealtime,
    ~sourceTiming?,
  )

  // Seed chain density from whatever progress this chain already has (from a
  // resumed DB state, or 0 on a fresh chain) - refined per-batch afterwards.
  let chainDensity = switch firstEventBlock {
  | Some(firstEventBlock) if progressBlockNumber > firstEventBlock && numEventsProcessed > 0. =>
    Some(numEventsProcessed /. (progressBlockNumber - firstEventBlock)->Int.toFloat)
  | _ => None
  }

  let (fetch, addresses) = Runtime.fetchParams(
    ~maxAddrInPartition=config.maxAddrInPartition,
    ~addressRows=resumedChainState.addressRows,
    ~progressBlockNumber,
    ~startBlock,
    ~endBlock=resumedChainState.endBlock,
    ~onEventRegistrations,
    ~knownHeight=resumedChainState.sourceBlockNumber,
    ~chainId=chainConfig.id,
    ~blockLag=chainConfig.blockLag,
    ~shouldRollbackOnReorg=config.shouldRollbackOnReorg,
    // The resumed depth, not the config one: the pre-threshold lag Rust keeps
    // must match the window reorg detection compares.
    ~maxReorgDepth=resumedChainState.maxReorgDepth,
    ~isInReorgThreshold,
    ~chainDensity,
    ~reorgThresholdReadyTolerance=config.reorgThresholdReadyTolerance,
    ~blockThrottle=chainConfig.blockThrottle,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
    ~firstEventBlock,
    ~clientFilterAddressThreshold=Runtime.clientFilterAddressThreshold(config),
    ~isResumed=true,
  )

  // Seed the stored reorg checkpoints (hash-only rows) so detection resumes
  // against the hashes scanned before the restart.
  let chainReorgCheckpoints =
    reorgCheckpoints->Array.filter(reorgCheckpoint => reorgCheckpoint.chainId === chainConfig.id)
  if chainReorgCheckpoints->Utils.Array.notEmpty {
    let seedPage = BufferPage.fromBlocks(
      chainReorgCheckpoints->Array.map((cp): BufferPage.observedBlock => {
        blockNumber: cp.blockNumber,
        blockHash: cp.blockHash,
      }),
      ~ecosystem=config.ecosystem.name,
    )
    handles.chainBuffer
    ->ChainBuffer.mergePage(seedPage, ~reorgThreshold=0, ~reportOnly=false)
    ->ignore
  }

  let chain = {
    logger,
    itemContext: {
      chainId: chainConfig.id,
      ecosystem: chainConfig.ecosystem,
      onEventRegistrations,
      onBlockRegistrations,
      onTransactionRegistrations,
    },
    handles,
    entities: EntityTables.make(config.userEntities->EntityTables.perChain),
    onRollbackHandlers,
  }
  let runtimeChain: Runtime.chain = {
    fetch,
    addresses,
    boundFieldsJson: logger.boundFieldsJson,
    // A block's time never changes, so the stored one stays true for the block
    // progress is at - and keeps the metric reporting from the first scrape
    // after a restart, rather than only once a batch commits.
    committedProgressBlockTime: resumedChainState.progressBlockTime,
    numEventsProcessed,
    readyAt: resumedChainState.timestampCaughtUpToHeadOrEndblock->Option.map(Date.getTime),
    reorgCheckpointIds: chainReorgCheckpoints->Array.map(cp => cp.checkpointId),
    reorgCheckpointBlockNumbers: chainReorgCheckpoints->Array.map(cp => cp.blockNumber),
  }
  (chain, runtimeChain)
}

let makeFromDbState = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~initialState: Persistence.initialState,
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
) => {
  let isInReorgThreshold = if initialState.cleanRun {
    false
  } else {
    // Check if any chain is in reorg threshold by comparing progress with sourceBlock - maxReorgDepth.
    initialState.chains->Array.some(resumedChainState =>
      isProgressInReorgThreshold(
        ~progressBlockNumber=resumedChainState.progressBlockNumber,
        ~sourceBlockNumber=resumedChainState.sourceBlockNumber,
        ~maxReorgDepth=resumedChainState.maxReorgDepth,
      )
    )
  }

  // `ready_at` is durable: a chain that once caught up resumes realtime, and the
  // deferred indexes committed alongside that stamp are not owed again.
  let isRealtime =
    initialState.chains->Array.length > 0 &&
      initialState.chains->Array.every(c => c.timestampCaughtUpToHeadOrEndblock->Option.isSome)

  let chains =
    initialState.chains->Array.map((resumedChainState: Persistence.initialChainState) => {
      let chainId = Config.getChain(config, ~chainId=resumedChainState.id)
      let chainConfig = config.chainMap->ChainMap.get(chainId)
      chainConfig->makeChainFromDbState(
        ~resumedChainState,
        ~reorgCheckpoints=initialState.reorgCheckpoints,
        ~isInReorgThreshold,
        ~isRealtime,
        ~config,
        ~contractMapping=initialState.contractMapping,
        ~registrationsByChainId,
        ~logger,
        ~sourceTiming?,
      )
    })

  let state = make(
    ~config,
    ~logger,
    ~storage,
    ~chains,
    ~isRealtime,
    ~targetBufferSize,
    ~inMemoryObjectsTarget?,
    ~holdRealtime,
    ~effectRetries?,
    ~effectCallRecorder?,
    ~committedFrontier=initialState.checkpointFrontier,
    ~writtenBlocks=initialState.chains
    ->Array.map(chain => (chain.id, chain.progressBlockNumber))
    ->WrittenBlocks.fromEntries,
    ~storedEffectCaches=initialState.cache,
    ~isDevelopmentMode,
    ~shouldUseTui,
    ~exitAfterFirstEventBlock,
    ~onError,
    ~onExit?,
    ~onArrivedAtHead?,
    ~clock=?sourceTiming->Option.flatMap(timing => timing.clock),
  )
  initialState.cache->Utils.Dict.forEach(({effectName, count, scope}) => {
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

let loadManager = (state: t) => state.loadManager
let onExit = (state: t) => state.onExit
let onArrivedAtHead = (state: t) => state.onArrivedAtHead
let isStopped = (state: t) => state.isStopped
let effectRetries = (state: t) => state.effectRetries
let effectCallRecorder = (state: t) => state.effectCallRecorder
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

// Returns how long the run took.
let endPreloadHandler = (stat: handlerStat, timerRef) => {
  stat.preloadPendingCount = stat.preloadPendingCount - 1
  if stat.preloadPendingCount === 0 {
    stat.preloadSeconds =
      stat.preloadSeconds +. stat.clock->Clock.secondsSince(stat.preloadPendingTimerRef)
  }
  let seconds = stat.clock->Clock.secondsSince(timerRef)
  stat.preloadSecondsTotal = stat.preloadSecondsTotal +. seconds
  stat.preloadCount = stat.preloadCount +. 1.
  seconds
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
  // correcting, so the pending rows carry over — this rollback's row for a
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
