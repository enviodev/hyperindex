// The fetch loop runs in Rust (`cli/src/fetching/`): what each chain fetches
// next, from which source, and what a response changes. ReScript builds a
// `ChainFetch` per chain from the chain's pieces, tells it the facts processing
// changes, and hears what fetching sets off through one dispatch.

module ChainFetch = {
  type t

  type params = {
    chainId: int,
    // The configured lag, which entering the reorg threshold leaves in place.
    blockLag: int,
    shouldRollbackOnReorg: bool,
    maxReorgDepth: int,
    hasContractRegister: bool,
    processingBlockNumber: int,
    chainDensity?: float,
    isInReorgThreshold: bool,
    // How close to the head the frontier counts as ready to enter the reorg
    // threshold.
    reorgThresholdReadyTolerance: int,
  }

  @send
  external makeNative: (
    Core.chainFetchCtor,
    params,
    FetchState.params,
    NodeJs.Buffer.t,
    FetchState.notice => unit,
    ChainBuffer.t,
    AddressStore.t,
    SourceManager.native,
    Logger.native,
    array<string>,
  ) => t = "make"

  // Makes the chain's fetch state too, seeding its stored addresses into
  // `addressStore`.
  let make = (
    params,
    ~fetchState: (FetchState.params, NodeJs.Buffer.t),
    ~onNotice,
    ~chainBuffer,
    ~addressStore,
    ~sourceManager: SourceManager.t,
    ~logger: Logger.t,
  ) => {
    let (fetchStateParams, addresses) = fetchState
    Core.getAddon().chainFetch->makeNative(
      params,
      fetchStateParams,
      addresses,
      onNotice,
      chainBuffer,
      addressStore,
      sourceManager.native,
      logger.output.native,
      logger.boundFieldsJson,
    )
  }

  // The chain's fetch state, as processing, rollback and contractRegister
  // read and change it.
  @send external knownHeight: t => int = "knownHeight"
  @send external blockLag: t => int = "blockLag"
  @send external startBlock: t => int = "startBlock"
  @send external endBlockNative: t => Nullable.t<int> = "endBlock"
  let endBlock = chainFetch => chainFetch->endBlockNative->Nullable.toOption
  @send external firstEventBlockNative: t => Nullable.t<int> = "firstEventBlock"
  let firstEventBlock = chainFetch => chainFetch->firstEventBlockNative->Nullable.toOption
  @send external setFirstEventBlock: (t, option<int>) => unit = "setFirstEventBlock"
  // Blocks holding an event a contractRegister runs on that hasn't run yet,
  // ascending and unique.
  @send external contractRegisterBacklog: t => array<int> = "contractRegisterBacklog"
  // The latest block whose items are all in the buffer: the lowest partition
  // frontier, capped at the head, and below the lowest block whose
  // contractRegister hasn't run.
  @send external bufferBlockNumber: t => int = "bufferBlockNumber"
  @send external partitionsCount: t => int = "partitionsCount"
  // The chain is indexing and has an item past the processing block number.
  @send external hasReadyItem: t => bool = "hasReadyItem"
  // The fetch frontier has reached the (lagged) head or the end block,
  // whether or not the buffer has been consumed yet.
  @send external isFetchingAtHead: t => bool = "isFetchingAtHead"
  // Frontier at (or within `reorgThresholdReadyTolerance` of) the lagged
  // head with no processable items left: the moment the chain can cross into
  // the reorg threshold.
  @send
  external isReadyToEnterReorgThreshold: (t, ~processingBlockNumber: int) => bool =
    "isReadyToEnterReorgThreshold"
  // Lower progress = further behind = higher priority for a batch.
  @send external progressPercentage: t => float = "progressPercentage"
  // Takes in what a contractRegister run over `builtBlockNumbers` added, and
  // takes the blocks it covered out of the backlog. Registrations may repeat:
  // the address store keeps each address's earliest.
  @send
  external registerContracts: (
    t,
    array<AddressStore.registration>,
    ~builtBlockNumbers: array<int>,
  ) => array<FetchState.notice> = "registerContracts"
  // Rolls back to `targetBlockNumber`, pruning the address store first;
  // returns the registrations the prune dropped, for storage to delete.
  @send
  external rollback: (t, ~targetBlockNumber: int) => array<AddressStore.rolledBackAddress> =
    "rollback"

  @send external setProcessingBlockNumber: (t, int) => unit = "setProcessingBlockNumber"
  @send external setChainDensity: (t, option<float>) => unit = "setChainDensity"
  // Shrinks the fetch lag to the configured one on entering the reorg threshold.
  @send external enterReorgThreshold: t => unit = "enterReorgThreshold"
  @send external bufferReadyCount: t => int = "bufferReadyCount"
  @send external isRegisteringContracts: t => bool = "isRegisteringContracts"
  // Starts a contractRegister run, returning the backlog it reads.
  @send external beginContractRegisterRun: t => array<int> = "beginContractRegisterRun"
  @send external endContractRegisterRun: t => unit = "endContractRegisterRun"
  // The backlog blocks a run covered that no response re-added while it ran.

  type counters = {
    blockRangeFetchSeconds: float,
    blockRangeFetchCount: float,
    blockRangeFetchedEvents: float,
    blockRangeFetchedBlocks: float,
  }
  @send external counters: t => counters = "counters"
}

// What fetching sets off outside it, as napi sends it: every kind an object,
// fields per kind.
type nativeEvent = {
  kind: string,
  chainId?: int,
  blockNumber?: int,
  rollback?: bool,
  message?: string,
  cause?: string,
}

type event =
  // Ready items may have arrived, or a wait ended.
  | ScheduleProcessing
  // A response brought blocks holding an event a contractRegister runs on.
  | ScheduleContractRegister({chainId: int})
  // The chains' metadata (fetched block, first event) moved.
  | StageMetadata
  // A response's hash differs from the stored one. With `rollback`, fetching has
  // already paused and dropped every in-flight query.
  | ReorgDetected({chainId: int, blockNumber: int, rollback: bool})
  // A failure no source can retry, already logged: the indexer stops with
  // `cause`, what a source threw, when there is one.
  | Failed({message: string, cause: option<string>})

let decode = (event: nativeEvent) =>
  switch event.kind {
  | "ScheduleContractRegister" =>
    ScheduleContractRegister({chainId: event.chainId->Option.getUnsafe})
  | "StageMetadata" => StageMetadata
  | "ReorgDetected" =>
    ReorgDetected({
      chainId: event.chainId->Option.getUnsafe,
      blockNumber: event.blockNumber->Option.getUnsafe,
      rollback: event.rollback->Option.getUnsafe,
    })
  | "Failed" => Failed({message: event.message->Option.getUnsafe, cause: event.cause})
  | _ => ScheduleProcessing
  }

type t

@send
external makeNative: (
  Core.fetcherCtor,
  array<ChainFetch.t>,
  float,
  bool,
  bool,
  Clock.native,
  nativeEvent => unit,
) => t = "make"

let make = (
  ~chains,
  ~targetBufferSize,
  ~exitAfterFirstEventBlock,
  ~isRealtime,
  ~clock: Clock.t,
  ~onEvent,
) =>
  Core.getAddon().fetcher->makeNative(
    chains,
    targetBufferSize,
    exitAfterFirstEventBlock,
    isRealtime,
    clock.native(),
    event => onEvent(event->decode),
  )

@send external scheduleFetch: t => unit = "scheduleFetch"
@send external setRealtime: (t, bool) => unit = "setRealtime"
// Resumes fetching, paused since a reorg was detected.
@send external endReorg: t => unit = "endReorg"
@send external stop: t => unit = "stop"
// Invalidates in-flight fetches and waiters, dropping the pending queries.
@send external invalidateInflight: t => unit = "invalidateInflight"
