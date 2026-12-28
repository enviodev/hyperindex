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

@tag("kind")
type chainItems =
  | Built({chainId: ChainId.t, items: ChainBuffer.builtItems})
  // Handed over ahead of the batch, as the chunk of `HandOverAhead`.
  | InChunk({chainId: ChainId.t, chunk: int})

type diffCheckpoint = {chainId: ChainId.t, checkpointId: Internal.checkpointId}

type readTime = {startedMs: float, seconds: float}

type refusal = {message: string, reason: string}
type refusedLookup = {number: int, refusal: refusal}

// What `RunLoop` calls the event at its turn is the front to Rust, and early runs are runs
// ahead of it. JavaScript says where the front is by the position of the last event stored,
// the one before it.
//
// Whether more events run ahead of the front, and why not.
type runsAhead =
  | GoOn
  // There are none left.
  | AreOver
  // The next is too far ahead, and the front waits for rows or for its next batch.
  | AreFarEnough
  // The next is too far ahead, and the front waits for something else than rows, such as
  // an effect.
  | WaitWithTheFront

// Rows of an entity within one chain scope, by id.
type wantedRows = {
  // What to tell once they are there.
  read: int,
  // Of the nearest event that wants one, and of the last.
  position: float,
  wantedUntil: float,
  entity: int,
  chainId?: ChainId.t,
  // A read by id in this scope, naming none.
  conditions: array<LoadCondition.t>,
  // Between NULs, which no id storage takes has: one string crosses faster than many.
  ids: string,
}

// Rows as they are after every batch up to `batch`: the last one, or they are not to
// be used. `outdated` are the places of those some batch changed since storage was
// asked, and `missing` the ids it has no row of.
type newestRows = {
  batch: float,
  rows: StorageClient.queryResult,
  bytes: float,
  outdated: array<int>,
  missing: array<string>,
}

type broughtRows = {count: int, time: readTime, newest?: newestRows}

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
  // The chains whose rows keep history in this batch.
  historyChainIds: array<ChainId.t>,
  // Every chain is ready: what `context.chain` says.
  isRealtime: bool,
}

type chainBlock = {chainId: ChainId.t, blockNumber: int}

// A checkpoint id per chain, as two arrays read side by side.
type frontier = StorageClient.frontier

// The rows of an entity within one chain scope a rollback changed: their ids,
// with the chain column of a per-chain entity.
type rolledBackRows = {entity: int, chainId?: ChainId.t, ids: StorageClient.queryResult}

// What `PlannedRuns` does next. Rows are named by numbers and events by their position.
// `Settled` in Rust.
type settled = {position: float, wrongRows: Uint32Array.t}

// `FiltersToRuns` in Rust.
type filtersToRuns = {
  runEnds: Uint32Array.t,
  numbers: Uint32Array.t,
  rowEnds: Uint32Array.t,
  rows: Uint32Array.t,
  introducedNumbers: Uint32Array.t,
  introducedTables: Uint32Array.t,
  introducedTexts: array<string>,
}

// `EffectsToDo` in Rust.
type retriedCall = {call: int, failures: int, failingForMs: float, waitMs: int}
type waitingForLimit = {effect: int, calls: int, waitedMs: float}

type effectsToDo = {
  // To read the stored outputs of.
  reads: Uint32Array.t,
  // To make, each with the number of its attempt.
  calls: Uint32Array.t,
  // Those no longer waited for, the same way.
  timedOut: Uint32Array.t,
  retried: array<retriedCall>,
  // Three numbers each: the call, the one whose attempt awaits it, and 1 where that is over
  // with it.
  failedForCallers: Uint32Array.t,
  // The handler of the event at the front is to get their errors.
  failedForFront: Uint32Array.t,
  // Handlers of events stored before went on without their outputs, which won't come.
  failedForStored: Uint32Array.t,
  // Events that used their outputs are stored.
  toStore: Uint32Array.t,
  // To let go of, but for those a run used since.
  toLetGoOf: Uint32Array.t,
  waitingForLimits: array<waitingForLimit>,
}

type runHandlers = {
  epoch: int,
  // Answers so many hand-overs, oldest first, with the numbers of the rows they named.
  answers: int,
  numbers: Uint32Array.t,
  // Rows to come JavaScript knows no number of, their tables and ids.
  introducedNumbers: Uint32Array.t,
  introducedTables: Uint32Array.t,
  introducedIds: array<unknown>,
  positions: Uint32Array.t,
  // Where the rows of each end in `rowNumbers`. Those past the last are what the run that
  // awaits answers asked for.
  rowEnds: Uint32Array.t,
  rowNumbers: Uint32Array.t,
  rows: array<Null.t<array<unknown>>>,
  filters: filtersToRuns,
  effects?: effectsToDo,
  // How often JavaScript had handed over by then.
  handOvers: int,
  // What `positions` count from.
  firstPosition: float,
  // The event among them whose run sees no rows but those told with it, and whether it gets
  // an answer to all else it asks for.
  onOwnRows?: float,
  awaitsAnswers: bool,
  // Once these ran: every row and number is let go of.
  forgetsRows: bool,
  // Up to here, the events that never ran are run without a word, in order.
  mayStartUntil: float,
  // One in so many of them, but for a stretch run in order.
  eventsPerProbe: float,
  settled?: settled,
  // The position of the first event not stored.
  front: float,
  // Its event waits for rows, outputs or something of its handler's own.
  isFrontWaiting: bool,
  // The handler of the event at the front fails, for good.
  hasFailed: bool,
  // Storage refused what it asks for.
  refusal?: refusal,
  // The rows and filters storage refused to read that runs wait for as they go on.
  refusedLookups: array<refusedLookup>,
}

// `HostRequest`. One with `request` waits for `answer` with it.
@tag("kind")
type request =
  | RunBatch({request: int, batch: batch})
  // The items of a batch of the chain to come, once those of the chunk `follows`
  // ran, or next: a batch that runs them names them by `chunk`. What was handed
  // over after `follows` before is not to run. Not answered.
  | HandOverAhead({chunk: int, follows?: int, chainId: ChainId.t, items: ChainBuffer.builtItems})
  // The rows `readRows` asked for as `read`, one result per read, in its
  // order with the time each took, or why storage refused one. Not answered.
  | RowsAnswer({
      read: int,
      rows: array<StorageClient.queryResult>,
      times: array<readTime>,
      refusal?: refusal,
    })
  // `ids` rows `wantRows` asked for are in memory, by a query of their own or,
  // with `queries` 0, one of another read. Every row of each of `reads` is there
  // now. Storage refused them when `brought` is absent. Not answered.
  | RowsBrought({
      reads: array<int>,
      entity: int,
      chainId?: ChainId.t,
      ids: int,
      queries: int,
      brought?: broughtRows,
    })
  // Run the handlers of these events, in this order, each once its rows are at hand: see
  // `HostRequest`. Not answered, but handed over.
  | RunHandlers({})
  // Storage was read by filters runs asked for, by so many values.
  | FiltersRead({
      entity: int,
      operation: string,
      time: readTime,
      queries: int,
      values: int,
      rows: int,
    })
  // How many events past the front to run ahead, when that changed: none while memory
  // has no room for the rows of more. Not answered.
  | LookAhead({events: float})
  | RunContractRegister({request: int, chainId: ChainId.t, items: ChainBuffer.builtItems})
  // A reorg on `reorgChainId` is being rolled back: nothing more of the chains
  // it may take back is sent until its write commits.
  | RollbackStarted({reorgChainId: ChainId.t})
  // A rollback to `bounds` is loaded in Rust: what the batch's handlers held
  // of the rolled-back state goes, and `changed` names every entity row it
  // changed. Answered `Done`.
  | LoadRollback({
      request: int,
      bounds: frontier,
      changed: array<rolledBackRows>,
      progressedChains: array<progressedChain>,
      committedProgress: array<chainBlock>,
      progressBeforeRollback: array<chainBlock>,
    })
  // A write committed: where it left each chain's checkpoints and blocks, and
  // the bounds of the rollback it carried.
  | Committed({frontier: frontier, writtenBlocks: array<chainBlock>, rollbackBounds?: frontier})
  | Exit({})
  | ArrivedAtHead({})
  // Report what only JavaScript counts, for a scrape. Answered `Metrics`,
  // with a runtime sample when `runtime`: taking one resets the event loop
  // histogram, so only a runtime scrape asks for it.
  | ReportMetrics({request: int, runtime: bool})
  | Failed({message: string, cause?: string, refusedWhile?: string})

// --- What ReScript answers. ---

type stagedChanges = {entity: int, chainId?: ChainId.t, handle: int}
type stagedEffectCache = {table: string, create: bool, handle: int}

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

// Rows of an entity within one chain scope a batch's handlers read and the
// batch doesn't hold.
type rowsToRead = {entity: int, chainId?: ChainId.t, conditions: array<LoadCondition.t>}

// Of a `RunHandlers`: its fields beside its `kind`.
external runHandlersOf: request => runHandlers = "%identity"

// `HostAnswer`. `Done(unit)` keeps Done an object, as napi reads every answer
// by its `kind`.
@tag("kind")
type answer =
  | Done(unit)
  | BatchDone({staged: staged, front: float})
  | Registrations({registrations: array<AddressStore.registration>})
  | Metrics({counters: HostCounters.t, runtime?: NodeRuntime.sample})

// --- The class. ---

@send
external startNative: (
  t,
  nativeTiming,
  Core.compiledRegistrations,
  array<startChain>,
  array<Core.scriptedSource>,
  Logger.native,
  Clock.native,
  request => unit,
) => unit = "start"

// Builds every chain and starts fetching and processing, with what the
// indexer's config says. A chain a test's `scriptedSources` serve fetches
// from them instead of config.yaml's.
let start = (
  indexer: t,
  ~sourceTiming,
  ~registrations: Core.compiledRegistrations,
  ~chains,
  ~scriptedSources: array<Core.scriptedSource>,
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) =>
  indexer->startNative(
    sourceTiming,
    registrations,
    chains,
    scriptedSources,
    logger.output.native,
    clock.native(),
    dispatch,
  )

type rowTable = {entity: int, chainId?: ChainId.t, conditions: array<LoadCondition.t>}
type addedEvents = {chainId: ChainId.t, blockNumbers: Uint32Array.t}
type writtenRows = {entity: int, handle: int}

// `FilterKind` in Rust.
type filterKind = {conditions: array<LoadCondition.t>, operation: string}

// An effect within one chain scope, as its calls name it from here on.
type effectRateLimit = {calls: int, perMs: int}
type effectToCall = {
  timeoutMs?: int,
  // None without a mode.
  backoff?: Internal.effectBackoff,
  rateLimit?: effectRateLimit,
  hasStoredOutputs: bool,
}

// All that runs did since the last time: see `HandedOver`.
type handedOver = {
  epoch: int,
  startsOverAt?: float,
  isRolledBack: bool,
  addedEvents: array<addedEvents>,
  batchEnd?: float,
  addedTables: array<rowTable>,
  namedTables: Uint32Array.t,
  namedIds: string,
  namedFilters: Uint32Array.t,
  filterValues: string,
  addedKinds: array<filterKind>,
  firstPosition: float,
  log: Uint32Array.t,
  written: array<writtenRows>,
  addedEffects: array<effectToCall>,
  firstAddedCall: int,
  addedCalls: Uint32Array.t,
  awaitedOutputs: Uint32Array.t,
  callsOver: Uint32Array.t,
  outputsLetGoOf: Uint32Array.t,
}
@send external handOver: (t, handedOver) => unit = "handOver"

type answered = {
  // The last batch or rollback that changed rows, with what the answer led to.
  // `newestRows` name the one they are as of.
  lastBatch: float,
  // About how much memory the rows take that the last batch changed.
  changedBytes: float,
}
@send external answer: (t, int, answer) => answered = "answer"
// The values of the row memory has by id, in field order: undefined where only
// storage can say, null where there is no row.
@send
external findRow: (
  t,
  ~entity: int,
  ~chainId: option<ChainId.t>,
  ~id: string,
) => Nullable.t<array<unknown>> = "findRow"
// Reads the rows a batch's handlers missed: the `RowsAnswer` request
// numbered `read` hands them back.
@send external readRows: (t, int, array<rowsToRead>) => unit = "readRows"
// Hands over what the runs ahead want in memory, where `findRow` finds it once a
// `RowsBrought` request names its read.
@send
external lookAhead: (t, ~front: float, ~runsAhead: runsAhead, array<wantedRows>) => unit =
  "lookAhead"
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
