// The indexer's loops run in Rust (`cli/src/processing/`): fetching, building
// batches, rolling back, running contractRegister handlers, and the moves
// between backfill and realtime. ReScript makes the runtime from each chain's
// pieces, starts it, and from then on only answers what it asks through one
// dispatch function, and reads what it reports.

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
  array<SourceManager.native>,
  Logger.native,
  Clock.native,
  request => unit,
) => t = "make"

let make = (
  ~config,
  ~chains,
  ~chainBuffers,
  ~addressStores,
  ~sourceManagers: array<SourceManager.t>,
  ~logger: Logger.t,
  ~clock: Clock.t,
  ~dispatch,
) =>
  Core.getAddon().runtime->makeNative(
    config,
    chains,
    chainBuffers,
    addressStores,
    sourceManagers,
    logger.output.native,
    clock.native(),
    dispatch,
  )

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

// One method's requests on one source, summed.
type sourceRequestMetrics = {
  sourceName: string,
  method: string,
  count: int,
  seconds: float,
  responseBlocks: option<int>,
  emptyResponseCount: int,
}

type sourceHeightMetrics = {sourceName: string, height: int}

type streamDisconnects = {reason: string, count: int}
type heightStreamMetrics = {
  sourceName: string,
  connectCount: int,
  disconnects: array<streamDisconnects>,
}

type contractAddressCount = {contractName: string, count: int}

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
  // In the chain's contract-id order.
  addressesByContract: array<contractAddressCount>,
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
  sourceRequests: array<sourceRequestMetrics>,
  // A source with no height yet is left out.
  sourceHeights: array<sourceHeightMetrics>,
  // Every source a wait has asked for a height stream, one that never
  // connected included.
  heightStreams: array<heightStreamMetrics>,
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
