// The indexer's running loops, in Rust (`cli/src/processing/`): fetching,
// building batches, rolling back, running contractRegister handlers, and the
// moves between backfill and realtime. `start` hands Rust each chain's
// registrations and where it starts; Rust builds the chain's address store,
// buffer, sources and fetch state (`cli/src/indexer/runtime.rs`). From then on
// ReScript only answers what the loops ask through one dispatch function, and
// reads what they report.

type t = Core.indexer

type eventRegistrationRecord = {
  index: int,
  contractName: string,
  dependsOnAddresses: bool,
  startBlock: option<int>,
}

type blockRegistrationRecord = {
  index: int,
  startBlock: option<int>,
  // Whether the handler reads block fields, which a source has to fetch.
  isFetched: bool,
}

type transactionRegistrationRecord = {index: int}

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

// Every production source is one Rust `Source` from the addon: HyperSync for
// EVM, Fuel and SVM, and RPC for EVM. Its answers cross napi as tagged objects
// whose shape is the ReScript type, so nothing here decodes them.

type rpcSourceConfig = {
  url: string,
  sourceFor: Source.sourceFor,
  ws?: string,
  headers?: dict<string>,
  // Rust fills in the defaults of what config.yaml leaves out.
  syncConfig: Config.sourceSyncOptions,
}

type sourcesConfig = {
  chainId: int,
  ecosystem: Ecosystem.name,
  // A missing API token fails here, with how to get one.
  hyperSync?: Config.hyperSync,
  rpcs: array<rpcSourceConfig>,
  maxAddressesPerRequest: int,
  userAgent: string,
}

let userAgent = `hyperindex/${Utils.EnvioPackage.value.version}`

@tag("kind")
type heightAnswer =
  | Height({height: int, requestStats: array<Source.requestStat>})
  | Failed({failure: Source.failure, requestStats: array<Source.requestStat>})

type addonSource = {
  name: string,
  sourceFor: Source.sourceFor,
  pollingInterval: int,
  poweredByHyperSync: bool,
  getHeight: unit => promise<heightAnswer>,
}

@send
external makeAddonSources: (
  Core.sourceCtor,
  sourcesConfig,
  BufferPage.buffer,
  Logger.native,
  array<string>,
) => array<addonSource> = "makeChainSources"

let fromAddonSource = (addonSource: addonSource): Source.t => {
  name: addonSource.name,
  sourceFor: addonSource.sourceFor,
  poweredByHyperSync: addonSource.poweredByHyperSync,
  pollingInterval: addonSource.pollingInterval,
  getHeight: async () =>
    switch await addonSource.getHeight() {
    | Height({height, requestStats}) => {result: Ok(height), requestStats}
    | Failed({failure, requestStats}) => {result: Error(failure), requestStats}
    },
  implementation: Native(addonSource->(Utils.magic: addonSource => Source.native)),
}

let sourcesOfConfig = (
  config: sourcesConfig,
  ~chainBuffer: BufferPage.buffer,
  ~logger: Logger.t,
): array<Source.t> =>
  Core.getAddon().source
  ->makeAddonSources(config, chainBuffer, logger.output.native, logger.boundFieldsJson)
  ->Array.map(fromAddonSource)

// The addon sources config.yaml names for a chain, which Rust builds. None for
// a chain whose sources JavaScript makes (`hostSourcesOf`).
let sourcesConfigOf = (chainConfig: Config.chain, ~maxAddressesPerRequest: int): option<
  sourcesConfig,
> => {
  let fromChainConfig = (~hyperSync=?, ~rpcs=[]) => Some({
    chainId: chainConfig.id->ChainId.toInt,
    ecosystem: chainConfig.ecosystem,
    ?hyperSync,
    rpcs,
    maxAddressesPerRequest,
    userAgent,
  })
  switch chainConfig.sourceConfig {
  | Config.EvmSourceConfig({hypersync, rpcs}) =>
    fromChainConfig(
      ~hyperSync=?hypersync,
      ~rpcs=rpcs->Array.map((rpc): rpcSourceConfig => {
        url: rpc.url,
        sourceFor: rpc.sourceFor,
        ws: ?rpc.ws,
        headers: ?rpc.headers,
        syncConfig: rpc.syncConfig,
      }),
    )
  | Config.FuelSourceConfig({hypersync})
  | Config.SvmSourceConfig({hypersync}) =>
    fromChainConfig(~hyperSync=hypersync)
  | Config.SimulateSourceConfig(_)
  | Config.CustomSources(_) =>
    None
  }
}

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
  | Config.EvmSourceConfig(_)
  | Config.FuelSourceConfig(_)
  | Config.SvmSourceConfig(_) => []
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

@send external chainSourceOfAddon: (Core.chainSourceCtor, Source.native) => chainSource = "ofAddon"
@send external chainSourceOfJs: (Core.chainSourceCtor, JsSource.native) => chainSource = "ofJs"

let chainSourcesOf = (
  sources: array<Source.t>,
  ~clock: Clock.t,
  // How the queries a JavaScript source receives name their registrations.
  ~resolveSelection=JsSource.unresolvable,
) =>
  sources->Array.map(source =>
    switch source.implementation {
    | Native(native) => Core.getAddon().chainSource->chainSourceOfAddon(native)
    | Js(js) =>
      Core.getAddon().chainSource->chainSourceOfJs(
        source->JsSource.make(~js, ~clock, ~resolveSelection),
      )
    }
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

// A chain's handlers as JavaScript registered them. Where the chain starts is
// the indexer's already.
type startChain = {
  chainId: ChainId.t,
  handlers: ChainBuffer.handlers,
  onEventRegistrations: array<eventRegistrationRecord>,
  onBlockRegistrations: array<blockRegistrationRecord>,
  onTransactionRegistrations: array<transactionRegistrationRecord>,
  sources?: sourcesConfig,
  boundFieldsJson: array<string>,
}

let startChainOf = (
  chainConfig: Config.chain,
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>,
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  ~maxAddressesPerRequest,
  ~logger: Logger.t,
): startChain => {
  chainId: chainConfig.id,
  handlers: ChainBuffer.handlersOf(
    ~ecosystem=chainConfig.ecosystem,
    ~onEventRegistrations,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
  ),
  onEventRegistrations: onEventRegistrations->Array.map((reg): eventRegistrationRecord => {
    index: reg.index,
    contractName: reg.eventConfig.contractName,
    dependsOnAddresses: reg.dependsOnAddresses,
    startBlock: reg.startBlock,
  }),
  onBlockRegistrations: onBlockRegistrations->Array.map((reg): blockRegistrationRecord => {
    index: reg.index,
    startBlock: reg.startBlock,
    isFetched: reg->BlockItem.isFetched,
  }),
  onTransactionRegistrations: onTransactionRegistrations->Array.map((
    reg
  ): transactionRegistrationRecord => {index: reg.index}),
  sources: ?(chainConfig->sourcesConfigOf(~maxAddressesPerRequest)),
  boundFieldsJson: logger.boundFieldsJson,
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
// they cover as columns, which become checkpoints when the batch is written.
type batch = {
  totalBatchSize: int,
  chains: array<chainItems>,
  progressedChains: array<progressedChain>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  // napi gives a missing array element as null, a missing field as undefined.
  checkpointBlockHashes: array<Null.t<string>>,
  checkpointEventsProcessed: array<int>,
  // Left out when the batch registered no address, as most don't.
  registeredAddresses: option<AddressRows.registered>,
  history: array<chainHistory>,
  // Every chain is ready: what `context.chain` says.
  isRealtime: bool,
}

type rolledBackAddressKey = {chainId: ChainId.t, address: NodeJs.Buffer.t, contractId: int}

type chainBlock = {chainId: ChainId.t, blockNumber: int}

type chainMeta = {
  chainId: ChainId.t,
  firstEventBlockNumber: option<int>,
  isHyperSync: bool,
  latestFetchedBlockNumber: int,
  readyAt: option<float>,
}

// `HostRequest`. One with `request` waits for `answer` with it.
@tag("kind")
type request =
  | RunBatch({request: int, batch: batch})
  | RunContractRegister({request: int, chainId: ChainId.t, items: ChainBuffer.builtItems})
  | RollbackPrepare({request: int, reorgChainId: ChainId.t, targetBlockNumber: int})
  | RollbackCommit({
      request: int,
      progressedChains: array<progressedChain>,
      rolledBackAddresses: array<rolledBackAddressKey>,
      committedProgress: array<chainBlock>,
    })
  | FinalizeBackfill({request: int, chainIds: array<ChainId.t>})
  | Exit({request: int})
  | StageChainMeta({chains: array<chainMeta>})
  | ArrivedAtHead({})
  | Failed({message: string, cause?: string})

// --- What ReScript answers. ---

type progressDiff = {chainId: ChainId.t, blockNumber: int, eventsProcessed: float}

// `HostAnswer`. `Done(unit)` keeps Done an object, as napi reads every answer
// by its `kind`.
@tag("kind")
type answer =
  | Done(unit)
  | Registrations({registrations: array<AddressStore.registration>})
  | RollbackPrepared({progressDiffs: array<progressDiff>, forkBlocks: array<chainBlock>})
  | RollbackCommitted(unit)
  | Finalized({readyAt: float})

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
}

@send
external startNative: (
  t,
  startConfig,
  array<startChain>,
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
  ~chains,
  ~hostSources: array<(ChainId.t, chainSource)>,
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) =>
  indexer->startNative(
    config,
    chains,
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
}
@send external activity: t => activity = "activity"
@send external shouldSaveHistory: t => array<chainHistory> = "shouldSaveHistory"

type safeCheckpoint = {
  chainId: ChainId.t,
  // A chain that can't roll back tracks none: everything committed is safe
  // from it.
  isTracked: bool,
  checkpointId: option<Internal.checkpointId>,
}
@send external safeCheckpoints: t => array<safeCheckpoint> = "safeCheckpoints"

// The checkpoints a write committed, as columns: what tells a later prune how
// far back it may go.
type writtenCheckpoints = {
  ids: array<Internal.checkpointId>,
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
}
@send
external recordWrittenCheckpoints: (t, writtenCheckpoints) => unit = "recordWrittenCheckpoints"

type chainMetrics = {
  chainId: ChainId.t,
  firstEventBlockNumber: option<int>,
  committedProgressBlockNumber: int,
  committedProgressBlockTime: option<int>,
  progressLatencyMs: option<int>,
  readyAt: option<float>,
  numEventsProcessed: float,
  bufferBlockNumber: int,
  // The end block once the chain has processed to it, else the head.
  knownHeight: int,
  sourceBlockNumber: int,
  startBlock: int,
  endBlock: option<int>,
  partitionsCount: int,
  blockRangeFetchSeconds: float,
  blockRangeFetchCount: float,
  blockRangeFetchedEvents: float,
  blockRangeFetchedBlocks: float,
  parseSeconds: float,
  reorgCount: int,
  reorgDetectedBlock: option<int>,
  rollbackTargetBlock: option<int>,
  poweredByHyperSync: bool,
  // Every live registration, an address registered for two contracts counted
  // twice.
  numAddresses: int,
  // Contract name and count, in the chain's contract-id order.
  addressesByContract: array<(string, int)>,
  addressStoreBytes: float,
  bufferRowCount: int,
  bufferBytes: float,
  // Partition queries in flight on the chain's sources.
  inFlightCount: int,
  // The status times count the status the sources are in now up to this
  // reading.
  idleSeconds: float,
  waitingForNewBlockSeconds: float,
  queryingSeconds: float,
  // Rate-limit waits, the one in progress included.
  rateLimitTimeMs: float,
  // Until the longest rate-limit window in progress resets.
  rateLimitResetInMs: option<float>,
}

type metrics = {
  isInReorgThreshold: bool,
  hasArrivedAtHead: bool,
  processingStalledOnFetchSeconds: float,
  rollbackSeconds: float,
  rollbackCount: int,
  rollbackEventsCount: float,
  chains: array<chainMetrics>,
  sourceRequests: array<Metrics.sourceRequestMetrics>,
  // A source with no height yet is left out.
  sourceHeights: array<Metrics.sourceHeightMetrics>,
  // Every source a wait has asked for a height stream, one that never
  // connected included.
  sourceHeightStreams: array<Metrics.sourceHeightStreamMetrics>,
}
@send external metrics: t => metrics = "metrics"
