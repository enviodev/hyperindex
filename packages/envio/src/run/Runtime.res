// The indexer's running loops, in Rust (`cli/src/processing/`): fetching,
// building batches, rolling back, running contractRegister handlers, and the
// moves between backfill and realtime. `start` hands Rust each chain's
// registrations and where it starts; Rust builds the chain's address store,
// buffer, sources and fetch state (`cli/src/indexer/runtime.rs`). From then on
// ReScript only answers what the loops ask through one dispatch function, and
// reads what they report.

type t = Core.indexer

// Where a chain's processing stands, as storage resumed it or, for the test
// indexer, as the run's block range puts it.
type chainProgress = {
  id: ChainId.t,
  startBlock: int,
  endBlock: option<int>,
  // The resumed depth, not the config one.
  maxReorgDepth: int,
  // -1 for a chain that has processed nothing.
  progressBlockNumber: int,
  // Unix seconds.
  progressBlockTime: option<int>,
  numEventsProcessed: float,
  firstEventBlockNumber: option<int>,
  // Unix milliseconds.
  readyAt: option<float>,
  sourceBlockNumber: int,
  // The last checkpoint processing committed on the chain.
  checkpointId: Internal.checkpointId,
}

// --- A chain's sources. ---

// Rust builds a chain's production sources from config.yaml at the start:
// HyperSync for EVM, Fuel and SVM, and RPC for EVM.

// A chain whose sources JavaScript makes (`hostSourcesOf`) rather than Rust
// from config.yaml.
let isHostSourced = (chainConfig: Config.chain) =>
  switch chainConfig.sourceConfig {
  | Config.SimulateSourceConfig(_) | Config.CustomSources(_) => true
  | Config.ConfigYamlSources => false
  }

let hostSourcedChainIds = (config: Config.t) =>
  config.chainMap
  ->ChainMap.values
  ->Array.filterMap(chainConfig => chainConfig->isHostSourced ? Some(chainConfig.id) : None)

// The sources JavaScript makes for a chain: the test indexer's simulated one,
// and the ready-made ones tests hand over.
let hostSourcesOf = (
  chainConfig: Config.chain,
  // As storage resolved it, which config.yaml's may not say.
  ~chainStartBlock: int,
  // The chain's store, which Rust builds at the start, before a source is
  // asked for anything.
  ~addressStore: unit => AddressStore.t,
): array<Source.t> =>
  switch chainConfig.sourceConfig {
  | Config.SimulateSourceConfig({items, getBlock, endBlock, ?page}) => [
      SimulateSource.make(
        ~items,
        ~getBlock,
        ~endBlock,
        ~chainStartBlock,
        ~addressStore,
        ~ecosystem=chainConfig.ecosystem,
        ~page,
      ),
    ]
  | Config.CustomSources(sources) => sources
  | Config.ConfigYamlSources => []
  }

// --- A chain's source timing. ---

// A chain's sources run in Rust (`cli/src/fetching/source_manager.rs`): which
// source each request goes to, retries and failover, and waits for new blocks.

// The wait a failing height poll earns: the first retry waits `initialMillis`,
// the n-th `initialMillis * n * 2`, never past `maxMillis`.
type retrySchedule = {initialMillis: int, maxMillis: int}

// Every field defaults to the production value. Only tests set them, to reach a
// stall, a recovery or a retry schedule without waiting out the real window.
type timing = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  heightRetry?: retrySchedule,
  heightPollTimeout?: int,
  // Every timer the manager and its height feeds arm, and every time they read.
  clock?: Clock.t,
}

type nativeTiming = {
  newBlockStallTimeout?: int,
  newBlockStallTimeoutRealtime?: int,
  stalledPollingInterval?: int,
  reducedPollingInterval?: int,
  recoveryTimeout?: float,
  heightRetryInitialMillis?: int,
  heightRetryMaxMillis?: int,
  heightPollTimeout?: int,
}

type chainSource

@send external chainSourceOfJs: (Core.chainSourceCtor, JsSource.native) => chainSource = "ofJs"

let chainSourcesOf = (
  sources: array<Source.t>,
  ~clock: Clock.t,
  // How the queries a JavaScript source receives name their registrations.
  ~resolveSelection=JsSource.unresolvable,
) =>
  sources->Array.map(source =>
    Core.getAddon().chainSource->chainSourceOfJs(source->JsSource.make(~clock, ~resolveSelection))
  )

let nativeTimingOf = (timing: timing): nativeTiming => {
  newBlockStallTimeout: ?timing.newBlockStallTimeout,
  newBlockStallTimeoutRealtime: ?timing.newBlockStallTimeoutRealtime,
  stalledPollingInterval: ?timing.stalledPollingInterval,
  reducedPollingInterval: ?timing.reducedPollingInterval,
  recoveryTimeout: ?timing.recoveryTimeout,
  heightRetryInitialMillis: ?(timing.heightRetry->Option.map(retry => retry.initialMillis)),
  heightRetryMaxMillis: ?(timing.heightRetry->Option.map(retry => retry.maxMillis)),
  heightPollTimeout: ?timing.heightPollTimeout,
}

// --- What a chain starts from. ---

// A chain to run. Its handlers are the compiled registrations'; where it
// starts is the indexer's already.
type startChain = {
  chainId: ChainId.t,
  boundFieldsJson: array<string>,
}

// --- What the runtime asks. ---

type progressedChain = {
  chainId: ChainId.t,
  batchSize: int,
  progressBlockNumber: int,
  // Timestamp of `progressBlockNumber` itself, never of a lower block, so it
  // measures how far behind chain time the committed progress is. `None` when
  // the source didn't return that block's header - during backfill it only
  // returns blocks carrying items, and an SVM slot may have produced no block
  // at all.
  progressBlockTime: option<int>,
  sourceBlockNumber: int,
  totalEventsProcessed: float,
}

type chainItems = {chainId: ChainId.t, items: ChainBuffer.builtItems}

type chainHistory = {chainId: ChainId.t, shouldSaveHistory: bool}

// A batch to run: its items by chain in the order they run, and the blocks
// they cover as columns.
type batch = {
  totalBatchSize: int,
  chains: array<chainItems>,
  progressedChains: array<progressedChain>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  // Every chain is ready: what `context.chain` says.
  isRealtime: bool,
}

type chainBlock = {chainId: ChainId.t, blockNumber: int}

type chainCheckpoint = {chainId: ChainId.t, checkpointId: Internal.checkpointId}

// A rollback diff's checkpoint: where the rollback left the chain.
type diffCheckpoint = {
  chainId: ChainId.t,
  checkpointId: Internal.checkpointId,
  blockNumber: int,
}

// The checkpoints a write creates for the blocks its batches cover, as
// columns: what a staged change looks its checkpoint up in.
type writeCheckpoints = {
  ids: array<Internal.checkpointId>,
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
  eventsProcessed: array<int>,
}

// The last block of each chain whose changes storage holds, and whether the
// pending rollback's diff is held.
type writtenBlocks = {
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
  isRollbackDiffWritten: bool,
}

// What storage keeps of a chain's metadata.
type storedChainMeta = {
  chainId: ChainId.t,
  firstEventBlock?: int,
  bufferBlock: int,
  // Unix milliseconds.
  readyAt?: float,
  isHyperSync: bool,
}

type storageOperation = WriteBatch | SetChainMeta | FinalizeBackfill | RollbackProgressDiff

type storageCallPhase = Before | After

// What a test makes of a storage call it intercepts, in place of the call.
type storageFault =
  // Fails as a store refusing it would.
  | Fail
  // The connection goes before anything of it is sent.
  | ConnectionLost
  // A write is sent, and the connection goes while its COMMIT is on its way.
  | CommitUncertain

// One storage call, as a test that intercepts storage sees it.
type storageCall = {
  operation: storageOperation,
  phase: storageCallPhase,
  // A write's history decision, by chain.
  history: array<chainHistory>,
  // The entity of each change set a write stages, with whether it keeps
  // history.
  changeSetEntities: array<int>,
  changeSetKeepsHistory: array<bool>,
  // The batches a write takes in that registered an address.
  registeringBatches: int,
  diffCheckpoints: array<diffCheckpoint>,
  // What a write or a metadata write stores of each chain.
  chainMeta: array<storedChainMeta>,
  // After a call that failed, what it failed with.
  error?: string,
}

// `HostRequest`. One with `request` waits for `answer` with it.
@tag("kind")
type request =
  | RunBatch({request: int, batch: batch})
  | RunContractRegister({request: int, chainId: ChainId.t, items: ChainBuffer.builtItems})
  // Reset the in-memory store and compute the rollback diff from the rows
  // above `bounds`, for the next write.
  | RollbackCommit({
      request: int,
      progressedChains: array<progressedChain>,
      bounds: array<chainCheckpoint>,
      // Where the rollback left each chain its diff moves, as written blocks.
      diffBlocks: array<chainBlock>,
      progressBeforeRollback: array<chainBlock>,
    })
  // Stage the in-memory store's changes of blocks up to `upToBlocks` past
  // `writtenBlocks`, the `batches` oldest unwritten batches' raw events and the
  // effect cache outputs to persist. Answered `Staged`.
  | StageWrite({
      request: int,
      batches: int,
      checkpoints: writeCheckpoints,
      diffCheckpoints: array<diffCheckpoint>,
      writtenBlocks: writtenBlocks,
      upToBlocks: writtenBlocks,
      history: array<chainHistory>,
      // Left out when no batch of the write registered an address.
      registeredAddresses?: AddressRows.registered,
    })
  // A write committed, leaving storage holding `writtenBlocks`;
  // `rolledBackChains` is where the rollback diff it carried left each chain.
  // Answered `Done`.
  | WriteCommitted({
      request: int,
      writtenBlocks: writtenBlocks,
      rolledBackChains: array<chainBlock>,
    })
  // A test intercepting storage sees a call. Answered `StorageCallAnswered`.
  | StorageCall({request: int, call: storageCall})
  | Exit({})
  | ArrivedAtHead({})
  // Report what only JavaScript counts, for a scrape. Answered `Metrics`,
  // with a runtime sample when `runtime`: taking one resets the event loop
  // histogram, so only a runtime scrape asks for it.
  | ReportMetrics({request: int, runtime: bool})
  // `context` is what a store was doing when it refused, and `cause` its own
  // error.
  | Failed({message: string, cause?: string, context?: string})

// --- What ReScript answers. ---

// `HostAnswer`. `Done(unit)` keeps Done an object, as napi reads every answer
// by its `kind`.
@tag("kind")
type answer =
  | Done(unit)
  | Registrations({registrations: array<AddressStore.registration>})
  | RollbackCommitted(unit)
  | Staged({
      changes: array<StorageClient.changes>,
      rawEvents?: int,
      effectCaches: array<StorageClient.effectCacheWrite>,
      // What staging took for each store, charged to its write time.
      postgresStagingSeconds: float,
      clickhouseStagingSeconds: float,
    })
  | StorageCallAnswered({fault?: storageFault, message?: string})
  | Metrics({counters: HostCounters.t, runtime?: NodeRuntime.sample})

// --- The class. ---

type startConfig = {
  targetBufferSize: float,
  batchSize: int,
  exitAfterFirstEventBlock: bool,
  // Set on a process driving part of a split run.
  holdRealtime: bool,
  keepProcessAlive: bool,
  shouldRollbackOnReorg: bool,
  maxAddrInPartition: int,
  clientFilterAddressThreshold: int,
  // How close to the head the frontier counts as ready to enter the reorg
  // threshold.
  reorgThresholdReadyTolerance: int,
  sourceTiming: nativeTiming,
  // A test sees every storage call first, as a `StorageCall` request.
  interceptStorage: bool,
}

@send
external startNative: (
  t,
  startConfig,
  Core.compiledRegistrations,
  array<startChain>,
  array<ChainId.t>,
  array<chainSource>,
  array<ChainId.t>,
  Logger.native,
  Clock.native,
  request => unit,
) => unit = "start"

// Builds every chain and starts fetching and processing. `hostSources` are
// the sources JavaScript made, each with its chain's id.
let start = (
  indexer: t,
  ~config,
  ~registrations: Core.compiledRegistrations,
  ~chains,
  ~hostSourcedChainIds: array<ChainId.t>,
  ~hostSources: array<(ChainId.t, chainSource)>,
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) =>
  indexer->startNative(
    config,
    registrations,
    chains,
    hostSourcedChainIds,
    hostSources->Array.map(((_, source)) => source),
    hostSources->Array.map(((chainId, _)) => chainId),
    logger.output.native,
    clock.native(),
    dispatch,
  )

// The chain's address store, shared with its fetch loop and sources.
@send external addressStore: (t, ChainId.t) => AddressStore.t = "addressStore"
@send external answer: (t, int, answer) => unit = "answer"
// Stops every loop for good, dropping what waits for an answer.
@send external stop: t => unit = "stop"
// The supervisor's go-ahead: every chain of the run reached the head.
@send external releaseRealtime: t => unit = "releaseRealtime"
@send external isRealtime: t => bool = "isRealtime"
// From when a reorg is detected until its rollback target is resolved.
@send external isResolvingReorg: t => bool = "isResolvingReorg"
// What the loops are doing now, for a caller waiting on them to settle.
type activity = {
  // A batch is being built or run, or the phase it led to is being finalized
  // or exited.
  isProcessing: bool,
  isRegisteringContracts: bool,
  // Caught up, owing the indexes and `ready_at` the next pass commits.
  shouldFinalizeIndexes: bool,
  processedBatchesCount: float,
  // A write is in flight.
  isWriting: bool,
  // Processed batches wait for a write.
  hasUnwrittenBatches: bool,
  // Storage calls parked on their retry timer after losing the connection.
  waitingOnDatabase: int,
  // Storage calls started and not finished, a test's hold on one included.
  storageCallsInFlight: int,
  // Storage calls that reached the database and have not answered.
  databaseCallsInFlight: int,
}
@send external activity: t => activity = "activity"

// Resolves once everything processed is written: false when a write failed or
// the indexer stopped first, which was reported already.
@send external flush: t => promise<bool> = "flush"
