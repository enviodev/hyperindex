// The indexer state. `t` is opaque: other modules read it through the accessors
// and change it only through the transitions and setters exposed here.

type rollbackState =
  | NoRollback
  | ReorgDetected({chainId: ChainId.t, blockNumber: int})
  | FindingReorgDepth
  | FoundReorgDepth({chainId: ChainId.t, rollbackTargetBlockNumber: int})
  | RollbackReady({eventsProcessedDiffByChain: dict<float>})

type t

let make: (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~chainStates: dict<ChainState.t>,
  ~isRealtime: bool,
  ~targetBufferSize: int=?,
  ~inMemoryObjectsTarget: float=?,
  ~holdRealtime: bool=?,
  ~committedFrontier: Frontier.t=?,
  ~storedEffectCaches: dict<Persistence.effectCacheRecord>=?,
  ~isDevelopmentMode: bool=?,
  ~shouldUseTui: bool=?,
  ~exitAfterFirstEventBlock: bool=?,
  ~onError: ErrorHandling.t => unit,
  ~onExit: unit => unit=?,
  ~onArrivedAtHead: unit => unit=?,
  ~clock: Clock.t=?,
) => t

let makeFromDbState: (
  ~config: Config.t,
  ~logger: Logger.t,
  ~storage: Persistence.storage,
  ~initialState: Persistence.initialState,
  ~registrationsByChainId: HandlerRegister.registrationsByChainId,
  ~isDevelopmentMode: bool=?,
  ~shouldUseTui: bool=?,
  ~exitAfterFirstEventBlock: bool=?,
  ~sourceTiming: SourceManager.timing=?,
  ~targetBufferSize: int=?,
  ~inMemoryObjectsTarget: float=?,
  ~holdRealtime: bool=?,
  ~onError: ErrorHandling.t => unit,
  ~onExit: unit => unit=?,
  ~onArrivedAtHead: unit => unit=?,
) => t

let unexpectedErrorMsg: string

// Read guards / transitions.
let isStale: (t, ~stateId: int) => bool
let isResolvingReorg: t => bool
let errorExit: (t, ErrorHandling.t) => unit
let stop: t => unit
let getChainState: (t, ~chainId: ChainId.t) => ChainState.t
let loggerForItem: (t, Internal.item) => Logger.t
let loggerForScope: (t, Internal.chainScope) => Logger.t
let enterReorgThreshold: t => unit
let beginReorg: (t, ~chainId: ChainId.t, ~blockNumber: int) => unit
let enterFindingReorgDepth: t => unit
let foundReorgDepth: (t, ~chainId: ChainId.t, ~rollbackTargetBlockNumber: int) => unit
let completeRollback: (t, ~eventsProcessedDiffByChain: dict<float>) => unit
let clearRollback: t => unit
let invalidateInflight: t => unit
let applyBatchProgress: (t, ~batch: Batch.t) => unit
let isProcessing: t => bool
let isRegisteringContracts: t => bool
let beginProcessing: t => unit
let endProcessing: t => unit
let requestProcessing: t => unit
// Whether processing was asked for while a batch was in flight, clearing it.
let takeProcessingRequest: t => bool
let markProcessingStalledOnFetch: t => unit
let recordProcessedBatch: t => unit
let createBatch: (t, ~batchSizeTarget: int) => promise<Batch.t>
let prebuildNextBatch: t => unit
let getSafeCheckpointIdByChain: t => array<(ChainId.t, option<Internal.checkpointId>)>

// Accessors.
let config: t => Config.t
let logger: t => Logger.t
let clock: t => Clock.t
let inMemoryObjectsTarget: t => float
let storage: t => Persistence.storage
let entities: t => EntityTables.t
let eachEntityTable: (
  t,
  (
    ~entityConfig: Internal.entityConfig,
    ~scope: Internal.chainScope,
    ~table: InMemoryTable.Entity.t,
  ) => unit,
) => unit
let effectState: t => EffectState.t
let storedEffectCaches: t => dict<Persistence.effectCacheRecord>
let committedFrontier: t => Frontier.t
let processedFrontier: t => Frontier.t
let committedCheckpointIdFor: (t, ~scope: Internal.chainScope) => Internal.checkpointId
let processedBatches: t => array<Batch.t>
let processedBatchesCount: t => int
let writeFiber: t => option<promise<unit>>
let finalizeFiber: t => option<promise<unit>>
let hasFailedWrite: t => bool
let chainMetaDirty: t => bool
let chainMetaThrottler: t => Throttler.t
let crossChainState: t => CrossChainState.t
let chainStates: t => dict<ChainState.t>
let isInReorgThreshold: t => bool
let shouldSaveHistory: t => dict<bool>
let isRealtime: t => bool
let markCaughtUpIfSettled: t => unit
let isReadyToEnterReorgThreshold: (t, ~batch: Batch.t) => bool
let shouldFinalizeIndexes: t => bool
// Wires the loop's way back in. IndexerLoop calls this as it starts.
let bindScheduleProcessing: (t, unit => unit) => unit
// IndexerLoop's answer to what the fetch loop sets off.
let bindFetchEvents: (t, Fetcher.event => unit) => unit
// Kicks a fetch tick unless the indexer stopped or a reorg is resolving.
let scheduleFetch: t => unit
let isHoldingRealtime: t => bool
let reportArrivalAtHead: t => unit
// The supervisor's go-ahead for a process driving part of a split run.
let releaseRealtime: t => unit
let markReady: (t, ~readyAt: Date.t) => unit
let reportFinished: t => unit
let rollbackState: t => rollbackState
let loadManager: t => LoadManager.t
let keepProcessAlive: t => bool
let exitAfterFirstEventBlock: t => bool
let onExit: t => option<unit => unit>
let isStopped: t => bool
let epoch: t => int
let lastPrunedAtMillis: t => dict<float>
let simulateDeadInputTracker: t => option<SimulateDeadInputTracker.t>

// Read-only snapshot of every metric; the single window into the mutable
// counters for the /metrics endpoint, the TUI and the console API.
let toMetrics: t => Metrics.t

// Metric counters.
let recordBatchDurations: (t, ~loadDuration: float, ~handlerDuration: float) => unit
let recordStalledOnStorageWrite: (t, ~seconds: float) => unit
type handlerStat
let handlerStatFor: (t, Internal.eventConfig) => handlerStat
let recordHandlerDuration: (handlerStat, ~duration: float) => unit
let startPreloadHandler: handlerStat => Clock.timeRef
let endPreloadHandler: (handlerStat, Clock.timeRef) => unit
let startStorageLoad: (t, ~storage: string, ~operation: string) => Clock.timeRef
let endStorageLoad: (
  t,
  Clock.timeRef,
  ~storage: string,
  ~operation: string,
  ~whereSize: int,
  ~size: int,
) => unit
let recordStorageWrite: (t, ~storage: string, ~timeSeconds: float) => unit
let recordHistoryPrune: (t, ~entityName: string, ~timeSeconds: float) => unit
let recordRollbackSuccess: (t, ~timeSeconds: float, ~rollbackedProcessedEvents: float) => unit

// Store domain operations.
let queueProcessedBatch: (t, ~batch: Batch.t) => unit
let drainBatchRun: t => Batch.t
let pendingRollback: t => option<Persistence.rollback>
let takeRollback: t => option<Persistence.rollback>
let markCommitted: (t, ~writtenFrontier: Frontier.t) => unit
let beginRollbackDiff: (
  t,
  ~floors: RollbackFloors.t,
  ~progressedChains: array<InternalTable.Chains.progressedChain>,
  ~rolledBackAddresses: array<AddressRows.key>,
) => Frontier.t
let recordWriteFailure: (t, exn) => unit
let abandonWrites: t => unit
let waitingOnDatabase: t => int
let waitForDatabase: (t, promise<unit>) => promise<unit>
let beginWriteFiber: (t, promise<unit>) => unit
let endWriteFiber: t => unit
let beginFinalizeFiber: (t, promise<unit>) => unit
let endFinalizeFiber: t => unit
let wakeCommitWaiters: t => unit
let addCommitWaiter: (t, unit => unit) => unit
let stageChainMeta: (t, dict<InternalTable.Chains.metaFields>) => unit
let takeChainMetaSnapshot: t => option<dict<InternalTable.Chains.metaFields>>
