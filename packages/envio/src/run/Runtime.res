// The one module that talks to the Rust runtime. The indexer's loops run in
// Rust (`cli/src/processing/`): fetching, building batches, rolling back,
// running contractRegister handlers, and the moves between backfill and
// realtime. ReScript builds each chain's Rust parts here (`makeChain`), makes
// the runtime from them, starts it, and from then on only answers what it asks
// through one dispatch function, and reads what it reports.

type t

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

// What a chain's fetching is made from.
type fetchParams = {
  chainId: ChainId.t,
  startBlock: int,
  endBlock: option<int>,
  onEventRegistrations: array<eventRegistrationRecord>,
  maxAddrInPartition: int,
  knownHeight: int,
  // The last block processing committed; fetching resumes past it.
  progressBlockNumber: int,
  onBlockRegistrations: array<blockRegistrationRecord>,
  onTransactionRegistrations: array<transactionRegistrationRecord>,
  // The configured lag. Rust keeps a larger one before the reorg threshold.
  blockLag: int,
  blockThrottle: int,
  firstEventBlock: option<int>,
  clientFilterAddressThreshold: option<int>,
  isResumed: bool,
  shouldRollbackOnReorg: bool,
  // The resumed depth, not the config one.
  maxReorgDepth: int,
  isInReorgThreshold: bool,
  hasContractRegister: bool,
  chainDensity?: float,
  // How close to the head the frontier counts as ready to enter the reorg
  // threshold.
  reorgThresholdReadyTolerance: int,
  addressLengths: array<int>,
  addressContractIds: array<int>,
  addressRegistrationBlocks: array<int>,
}

// What a chain starts from.
type chain = {
  fetch: fetchParams,
  // The chain's stored addresses, laid out as `fetch` says.
  addresses: NodeJs.Buffer.t,
  boundFieldsJson: array<string>,
  committedProgressBlockTime: option<int>,
  numEventsProcessed: float,
  // Milliseconds since the epoch.
  readyAt: option<float>,
  // The checkpoints still inside the reorg window, ascending.
  reorgCheckpointIds: array<Internal.checkpointId>,
  reorgCheckpointBlockNumbers: array<int>,
}

type chainCheckpoint = {chainId: ChainId.t, checkpointId: Internal.checkpointId}

type config = {
  targetBufferSize: float,
  batchSize: int,
  exitAfterFirstEventBlock: bool,
  isRealtime: bool,
  // Set on a process driving part of a split run.
  holdRealtime: bool,
  keepProcessAlive: bool,
  sharesCheckpointsAcrossChains: bool,
  shouldRollbackOnReorg: bool,
  committedFrontier: array<chainCheckpoint>,
}

@send external maxChainConcurrencyNative: Core.runtimeCtor => int = "maxChainConcurrency"

// Most parallel in-flight queries a single chain may have at once, across all
// its partitions.
let maxChainConcurrency = () => Core.getAddon().runtime->maxChainConcurrencyNative

// The registered-address count past which a contract is filtered client-side.
// By default a fifth of the chain's concurrency budget, so a single busy
// contract can't monopolise the query slots whatever the partition size.
//
// Fuel and SVM route through the address store like EVM does, so the
// client-side path works for them - but their address counts are nowhere near
// the threshold, so switching would only trade a server-side filter that costs
// nothing today for an over-fetch. Keep them server-side until a chain actually
// needs it.
let clientFilterAddressThreshold = (config: Config.t) =>
  switch config.ecosystem.name {
  | Evm =>
    Some(
      config.clientFilterAddressThreshold->Option.getOr(
        config.maxAddrInPartition * maxChainConcurrency() / 5,
      ),
    )
  | Fuel | Svm => None
  }

// The chain's params, and its stored addresses packed into one buffer for
// Rust to seed the address store with.
let fetchParams = (
  ~chainId: ChainId.t,
  ~startBlock,
  ~endBlock,
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~addressRows: AddressRows.seedRows,
  ~maxAddrInPartition,
  ~knownHeight,
  ~progressBlockNumber,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>,
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  ~blockLag,
  ~blockThrottle,
  ~firstEventBlock,
  ~clientFilterAddressThreshold,
  ~isResumed,
  ~shouldRollbackOnReorg,
  ~maxReorgDepth,
  ~isInReorgThreshold,
  ~chainDensity,
  ~reorgThresholdReadyTolerance,
): (fetchParams, NodeJs.Buffer.t) => {
  let (addressBytes, addressLengths) = AddressRows.packBuffers(addressRows.addresses)
  (
    {
      chainId,
      startBlock,
      endBlock,
      onEventRegistrations: onEventRegistrations->Array.map((reg): eventRegistrationRecord => {
        index: reg.index,
        contractName: reg.eventConfig.contractName,
        dependsOnAddresses: reg.dependsOnAddresses,
        startBlock: reg.startBlock,
      }),
      maxAddrInPartition,
      knownHeight,
      progressBlockNumber,
      onBlockRegistrations: onBlockRegistrations->Array.map((reg): blockRegistrationRecord => {
        index: reg.index,
        startBlock: reg.startBlock,
        isFetched: reg->BlockItem.isFetched,
      }),
      onTransactionRegistrations: onTransactionRegistrations->Array.map((
        reg
      ): transactionRegistrationRecord => {index: reg.index}),
      blockLag,
      blockThrottle,
      firstEventBlock,
      clientFilterAddressThreshold,
      isResumed,
      shouldRollbackOnReorg,
      maxReorgDepth,
      isInReorgThreshold,
      hasContractRegister: onEventRegistrations->Array.some(registration =>
        registration.contractRegister !== None
      ),
      ?chainDensity,
      reorgThresholdReadyTolerance,
      addressLengths,
      addressContractIds: addressRows.contractIds,
      addressRegistrationBlocks: addressRows.registrationBlocks,
    },
    addressBytes,
  )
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

// The sources config.yaml names for a chain. Building them is where a missing
// API token is reported.
let makeSources = (
  ~chainConfig: Config.chain,
  ~addressStore: AddressStore.t,
  ~chainBuffer: ChainBuffer.t,
  ~logger: Logger.t,
  ~maxAddressesPerRequest: int,
): array<Source.t> => {
  let fromChainConfig = (~hyperSync=?, ~rpcs=[]) =>
    sourcesOfConfig(
      {
        chainId: chainConfig.id->ChainId.toInt,
        ecosystem: chainConfig.ecosystem,
        ?hyperSync,
        rpcs,
        maxAddressesPerRequest,
        userAgent,
      },
      ~chainBuffer,
      ~logger,
    )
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
  | Config.SimulateSourceConfig({items, getBlock, endBlock, ?page}) => [
      SimulateSource.make(
        ~items,
        ~getBlock,
        ~endBlock,
        ~addressStore,
        ~ecosystem=chainConfig.ecosystem,
        ~page,
      ),
    ]
  // For tests: use ready-to-use sources directly
  | Config.CustomSources(sources) => sources
  }
}

// --- A chain's source manager. ---

// A chain's sources run in Rust (`cli/src/fetching/source_manager.rs`): which
// source each request goes to, retries and failover, and waits for new blocks.
// The fetch loop calls it there directly; this binds what runs outside the loop:
// a `latest` start block's height, and the metrics.

type sourceManager

// The wait a failing height poll earns: the first retry waits `initialMillis`,
// the n-th `initialMillis * n * backoffMultiplicative`, never past `maxMillis`.
type retrySchedule = {initialMillis: int, backoffMultiplicative: int, maxMillis: int}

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
  heightRetryBackoffMultiplicative?: int,
  heightRetryMaxMillis?: int,
  heightPollTimeout?: int,
}

type chainSource

@send external chainSourceOfAddon: (Core.chainSourceCtor, Source.native) => chainSource = "ofAddon"
@send external chainSourceOfJs: (Core.chainSourceCtor, JsSource.native) => chainSource = "ofJs"

@send
external makeSourceManagerNative: (
  Core.sourceManagerCtor,
  array<chainSource>,
  Logger.native,
  array<string>,
  bool,
  Clock.native,
  nativeTiming,
) => sourceManager = "make"

let makeSourceManager = (
  ~sources: array<Source.t>,
  ~logger: Logger.t,
  ~isRealtime,
  ~timing: timing={},
  // How the queries a JavaScript source receives name their registrations.
  ~resolveSelection=JsSource.unresolvable,
): sourceManager => {
  let clock = timing.clock->Option.getOr(Clock.real)
  let chainSources = sources->Array.map(source =>
    switch source.implementation {
    | Native(native) => Core.getAddon().chainSource->chainSourceOfAddon(native)
    | Js(js) =>
      Core.getAddon().chainSource->chainSourceOfJs(
        source->JsSource.make(~js, ~clock, ~resolveSelection),
      )
    }
  )
  Core.getAddon().sourceManager->makeSourceManagerNative(
    chainSources,
    logger.output.native,
    logger.boundFieldsJson,
    isRealtime,
    clock.native(),
    {
      newBlockStallTimeout: ?timing.newBlockStallTimeout,
      newBlockStallTimeoutRealtime: ?timing.newBlockStallTimeoutRealtime,
      stalledPollingInterval: ?timing.stalledPollingInterval,
      reducedPollingInterval: ?timing.reducedPollingInterval,
      recoveryTimeout: ?timing.recoveryTimeout,
      heightRetryInitialMillis: ?(timing.heightRetry->Option.map(retry => retry.initialMillis)),
      heightRetryBackoffMultiplicative: ?(
        timing.heightRetry->Option.map(retry => retry.backoffMultiplicative)
      ),
      heightRetryMaxMillis: ?(timing.heightRetry->Option.map(retry => retry.maxMillis)),
      heightPollTimeout: ?timing.heightPollTimeout,
    },
  )
}

@send external poweredByHyperSync: sourceManager => bool = "poweredByHyperSync"

// Resolves at the first height above `knownHeight` that any eligible source
// reports. Never gives up.
@send
external waitForNewBlock: (
  sourceManager,
  ~knownHeight: int,
  ~isRealtime: bool,
  ~reducedPolling: bool,
) => promise<int> = "waitForNewBlock"

// Flattened (source, method) aggregates for envio_source_request_*.
type requestStatSample = {
  sourceName: string,
  method: string,
  count: int,
  seconds: float,
  responseBlocks?: int,
  emptyResponseCount: int,
}
@send
external requestStatSamples: sourceManager => array<requestStatSample> = "requestStatSamples"

// Per-source known heights for envio_source_known_height. Sources with no
// observed height yet are skipped.
type sourceHeightSample = {sourceName: string, height: int}
@send
external sourceHeightSamples: sourceManager => array<sourceHeightSample> = "sourceHeightSamples"

// Per-source height subscription health for envio_source_height_stream_*. Every
// source a wait has asked for a stream is reported, including one whose stream
// has never come up. A source never asked is skipped.
type streamDisconnects = {reason: string, count: int}
type heightStreamSample = {
  sourceName: string,
  connectCount: int,
  disconnects: array<streamDisconnects>,
}
@send
external heightStreamSamples: sourceManager => array<heightStreamSample> = "heightStreamSamples"

// Each accessor adds the in-progress interval of the current status, so a
// scrape during a long idle/wait/query isn't stale until the next transition.
@send external idleSeconds: sourceManager => float = "idleSeconds"
@send external waitingForNewBlockSeconds: sourceManager => float = "waitingForNewBlockSeconds"
@send external queryingSeconds: sourceManager => float = "queryingSeconds"

// Partition queries currently in flight on this chain's sources.
@send external inFlightCount: sourceManager => int = "inFlightCount"

// Total time the indexer spent waiting on rate limits, including any
// currently-in-progress window.
@send external rateLimitTimeMs: sourceManager => float = "rateLimitTimeMs"

// Milliseconds remaining until the longest active rate-limit window resets, or
// None if not currently waiting.
@send @return(nullable)
external rateLimitResetInMs: sourceManager => option<float> = "rateLimitResetInMs"

// --- A chain's Rust parts. ---

// What the runtime runs a chain on, each a Rust object JavaScript holds a
// handle to.
type chainHandles = {
  // The chain-wide address index. The same handle this chain's source clients
  // hold.
  addressStore: AddressStore.t,
  // The chain's fetched rows, kept from a response's merge until the runtime
  // removes them.
  chainBuffer: ChainBuffer.t,
  sourceManager: sourceManager,
}

let makeChain = (
  ~chainConfig: Config.chain,
  ~config: Config.t,
  // The mapping storage holds: the ids stored rows carry, not the ids this
  // config derives.
  ~contractMapping: ContractMapping.t,
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>,
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  ~logger: Logger.t,
  ~isRealtime,
  ~sourceTiming=?,
): chainHandles => {
  // Before the buffer and the sources: the runtime registers this chain's
  // addresses into it, and every source client holds the same handle.
  let addressStore = AddressStore.make(
    ~ecosystem=config.ecosystem.name,
    ~contracts=AddressStore.contractsOf(~onEventRegistrations, ~contractMapping),
  )
  // Before the sources, which take their compiled registrations from it.
  let chainBuffer = ChainBuffer.makeForChain(
    ~ecosystem=config.ecosystem.name,
    ~onEventRegistrations,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
    ~shouldChecksum=!config.lowercaseAddresses,
    ~addressStore,
  )
  let sources = makeSources(
    ~chainConfig,
    ~addressStore,
    ~chainBuffer,
    ~logger,
    ~maxAddressesPerRequest=config.maxAddrInPartition,
  )
  {
    addressStore,
    chainBuffer,
    sourceManager: makeSourceManager(
      ~sources,
      ~logger,
      ~isRealtime,
      ~timing=?sourceTiming,
      ~resolveSelection=JsSource.resolveSelectionOf(
        ~onEventRegistrations,
        ~onBlockRegistrations,
        ~onTransactionRegistrations,
      ),
    ),
  }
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

type stagedAddress = {
  chainId: ChainId.t,
  address: NodeJs.Buffer.t,
  contractId: int,
  registrationBlock: int,
  checkpointId: Internal.checkpointId,
}

type chainHistory = {chainId: ChainId.t, shouldSaveHistory: bool}

// A batch to run: its items by chain in the order they run, and its
// checkpoints as columns.
type batch = {
  totalBatchSize: int,
  chains: array<chainItems>,
  progressedChains: array<progressedChain>,
  checkpointIds: array<Internal.checkpointId>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  // napi gives a missing array element as null, a missing field as undefined.
  checkpointBlockHashes: array<Null.t<string>>,
  checkpointItemsCount: array<int>,
  checkpointEventsProcessed: array<int>,
  registeredAddresses: array<stagedAddress>,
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
  | RollbackCommitted({diffFrontier: array<chainCheckpoint>})
  | Finalized({readyAt: float})

// --- The class. ---

@send
external makeNative: (
  Core.runtimeCtor,
  config,
  array<chain>,
  array<ChainBuffer.t>,
  array<AddressStore.t>,
  array<sourceManager>,
  Logger.native,
  Clock.native,
  request => unit,
) => t = "make"

let make = (
  ~config,
  ~chains: array<(chain, chainHandles)>,
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) => {
  let handles = chains->Array.map(((_, handles)) => handles)
  Core.getAddon().runtime->makeNative(
    config,
    chains->Array.map(((chain, _)) => chain),
    handles->Array.map(handles => handles.chainBuffer),
    handles->Array.map(handles => handles.addressStore),
    handles->Array.map(handles => handles.sourceManager),
    logger.output.native,
    clock.native(),
    dispatch,
  )
}

@send external start: t => unit = "start"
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
}

type metrics = {
  isInReorgThreshold: bool,
  hasArrivedAtHead: bool,
  processingStalledOnFetchSeconds: float,
  rollbackSeconds: float,
  rollbackCount: int,
  rollbackEventsCount: float,
  chains: array<chainMetrics>,
}
@send external metrics: t => metrics = "metrics"
