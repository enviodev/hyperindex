// The indexer's running loops, in Rust (`cli/src/engine/`): fetching,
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
// HyperSync for EVM, Fuel and SVM, and RPC for EVM and SVM.

// A test runs a chain on scripted sources instead (`Runtime.start`'s
// `~scriptedSources`).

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
  // The test indexer's `simulate` items as JSON: the chain's one source then.
  simulate?: string,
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

type diffCheckpoint = {chainId: ChainId.t, checkpointId: Internal.checkpointId}

// A batch to run: its items by chain in the order they run, and the blocks
// they cover as columns, with the checkpoint each block's rows are staged at.
type batch = {
  chains: array<chainItems>,
  progressedChains: array<progressedChain>,
  checkpointIds: array<Internal.checkpointId>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  checkpointEventsProcessed: array<int>,
  // Set when the batch carries a rollback: the checkpoints its restored rows
  // are staged at, ahead of the batch's own.
  diffCheckpoints: array<diffCheckpoint>,
  // Every chain is ready: what `context.chain` says.
  isRealtime: bool,
}

type chainBlock = {chainId: ChainId.t, blockNumber: int}

// A checkpoint id per chain, as two arrays read side by side.
type frontier = StorageClient.frontier

// `HostRequest`. One with `request` waits for `answer` with it.
@tag("kind")
type request =
  | RunBatch({request: int, batch: batch})
  | RunContractRegister({request: int, chainId: ChainId.t, items: ChainBuffer.builtItems})
  // A reorg on `reorgChainId` is being rolled back: nothing more of the chains
  // it may take back is sent until its write commits.
  | RollbackStarted({reorgChainId: ChainId.t})
  // Reset the in-memory store and load what the rollback restores, from above
  // `bounds`. Answered `Done`.
  | LoadRollback({
      request: int,
      bounds: frontier,
      progressedChains: array<progressedChain>,
      committedProgress: array<chainBlock>,
      progressBeforeRollback: array<chainBlock>,
    })
  // A write committed: where it left each chain's checkpoints and blocks, and
  // the bounds of the rollback it carried.
  | Committed({frontier: frontier, writtenBlocks: array<chainBlock>, rollbackBounds?: frontier})
  // Another handler thread runs the chain from now on, and everything this one
  // changed of it is written: its entities are to be read from storage again.
  | ForgetChain({chainId: ChainId.t})
  // Load the handlers on another thread, which hands itself over with
  // `attachHandlerThread`, or say it can't be with `refuseHandlerThread`.
  | StartHandlerThread({threadIndex: int})
  // Everything is processed and written: send the deliveries still waiting, and
  // write the lines logged so far. Answered `Done`.
  | FinishBeforeExit({request: int})
  | Exit({})
  // Report what only JavaScript counts, for a scrape. Answered `Metrics`,
  // with a runtime sample when `runtime`: taking one resets the event loop
  // histogram, so only a runtime scrape asks for it.
  | ReportMetrics({request: int, runtime: bool})
  | Failed({message: string, cause?: string, refusedWhile?: string})

// --- What ReScript answers. ---

type stagedChanges = {entity: int, chainId?: ChainId.t, handle: int}
type stagedEffectCache = {table: string, handle: int}

// What a batch's handlers left to write, staged for the runtime to commit.
type staged = {
  rawEvents?: int,
  deliveries?: int,
  changes: array<stagedChanges>,
  effectCaches: array<stagedEffectCache>,
  // How long staging took for each store, charged to its write.
  postgresStagingSeconds: float,
  clickhouseStagingSeconds: float,
}

// `HostAnswer`. `Done(unit)` keeps Done an object, as napi reads every answer
// by its `kind`.
@tag("kind")
type answer =
  | Done(unit)
  // A handler threw, which is logged. This thread runs no more
  // handlers, and answers no other request for them.
  | HandlerThrew({chainId: ChainId.t, blockNumber: int})
  | RollbackHandlerThrew({chainId: ChainId.t})
  | BatchDone({staged: staged, heapUse: float})
  | Registrations({registrations: array<AddressStore.registration>})
  | Metrics({counters: HostCounters.t, runtime?: NodeRuntime.sample})

// --- The class. ---

@send
external startNative: (
  t,
  nativeTiming,
  Nullable.t<Core.compiledRegistrations>,
  array<startChain>,
  array<Core.scriptedSource>,
  Logger.native,
  Clock.native,
  request => unit,
) => unit = "start"

// Builds every chain and starts fetching and processing, with what the
// indexer's config says. With `registrations` this thread runs handlers, and
// without them the ones that attached before do. A chain a test's
// `scriptedSources` serve fetches from them instead of config.yaml's.
let start = (
  indexer: t,
  ~sourceTiming: nativeTiming={},
  ~registrations: option<Core.compiledRegistrations>=?,
  ~chains,
  ~scriptedSources: array<Core.scriptedSource>=[],
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) =>
  indexer->startNative(
    sourceTiming,
    registrations->Nullable.fromOption,
    chains,
    scriptedSources,
    logger.output.native,
    clock.native(),
    dispatch,
  )

@send external answer: (t, int, answer) => unit = "answer"
// Hands this thread, ready to run handlers, to the run the main one starts.
@send
external attachHandlerThread: (
  t,
  Core.compiledRegistrations,
  request => unit,
  Clock.native,
) => unit = "attachHandlerThread"

type rateLimitSlots = {granted: int, windowEndsInMs: float}
// Takes up to `wanted` calls from the current window of the rate limit named
// `limit`, which every handler thread takes from.
@send
external takeRateLimitSlots: (
  t,
  Clock.native,
  ~limit: string,
  ~callsPerDuration: int,
  ~durationMs: int,
  ~wanted: int,
) => rateLimitSlots = "takeRateLimitSlots"

// Whether an effect's outputs can be read from the cache table: any handler
// thread may have written the first since the start.
@send external holdsEffectCache: (t, string) => bool = "holdsEffectCache"

// Stops every loop for good, dropping what waits for an answer.
@send external stop: t => unit = "stop"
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
  // A write is queued or on its way to storage.
  isCommitting: bool,
}
@send external activity: t => activity = "activity"
