// A chain's fetch state lives in Rust (`cli/src/fetching/`), where the fetch
// loop plans and applies queries. This module binds what processing, rollback
// and contractRegister still read and change of it from ReScript. Rust holds
// the registrations as the plain records it reads and names them by index; the
// binding keeps the chain's registrations by those indexes for the JavaScript
// sources that read a query's selection.

// What a partition fetches, one list per table a source can query: event
// registrations select logs, block registrations select blocks, transaction
// registrations select transactions. Not all of them empty.
type selection = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  // Only the registrations that select block fields: a block handler reading
  // just the number is generated locally and never reaches a source.
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  // Whether the partition's queries are built from its own address list
  // (server-side address filtering). This is the *partition* property; not to
  // be confused with the per-registration `Internal.onEventRegistration.dependsOnAddresses`.
  dependsOnAddresses: bool,
  // Contract names this query fetches address-free even though their
  // registrations depend on addresses. The source passes these to the client so
  // their log selections carry no server-side address filter; the client then
  // gates each item against the chain's address store instead of the
  // partition's set. Absent for normal partitions.
  clientFilteredContracts?: array<string>,
  // The earliest block any of these registrations can produce an item at.
  // Absent when a registration is unrestricted and so can fire from the chain
  // start. Build selections through `makeSelection` rather than as literals, or
  // this goes stale.
  startBlock?: int,
}

// The earliest block any of the registrations can produce an item at, or `None`
// when one of them is unrestricted. Nothing below it is worth querying.
let deriveSelectionStartBlock = (startBlocks: array<option<int>>) => {
  let earliest = ref(None)
  let idx = ref(0)
  let unrestricted = ref(startBlocks->Utils.Array.isEmpty)
  while !unrestricted.contents && idx.contents < startBlocks->Array.length {
    switch startBlocks->Array.getUnsafe(idx.contents) {
    | None => unrestricted := true
    | Some(startBlock) =>
      switch earliest.contents {
      | Some(current) if current <= startBlock => ()
      | _ => earliest := Some(startBlock)
      }
    }
    idx := idx.contents + 1
  }
  unrestricted.contents ? None : earliest.contents
}

let makeSelection = (
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>=[],
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>=[],
  ~dependsOnAddresses,
  ~clientFilteredContracts=?,
) => {
  onEventRegistrations,
  onBlockRegistrations,
  onTransactionRegistrations,
  dependsOnAddresses,
  ?clientFilteredContracts,
  startBlock: ?deriveSelectionStartBlock(
    Array.concat(
      onEventRegistrations->Array.map(reg => reg.startBlock),
      onBlockRegistrations->Array.map(reg => reg.startBlock),
    ),
  ),
}

// A query for blocks alone reads no further than the height the chain knows:
// the source picks the blocks to read within its range and answers for the
// gaps between them, which can't run past the head.
let sourceToBlock = (selection: selection, ~toBlock, ~knownHeight) =>
  switch (selection.onEventRegistrations, selection.onTransactionRegistrations) {
  | ([], []) =>
    Some(toBlock->Option.mapOr(knownHeight, toBlock => Pervasives.min(toBlock, knownHeight)))
  | _ => toBlock
  }

type native

type t = {
  native: native,
  // Not used for logic - only metadata
  chainId: ChainId.t,
  // The registrations Rust names by index, resolved for the queries' selections.
  onEventRegistrationsByIndex: Utils.Map.t<int, Internal.onEventRegistration>,
  onBlockRegistrationsByIndex: Utils.Map.t<int, Internal.onBlockRegistration>,
  onTransactionRegistrationsByIndex: Utils.Map.t<int, Internal.onTransactionRegistration>,
}

// What fetch state has to tell an operator. It decides nothing from these; the
// chain that owns it turns them into log lines.
type notice =
  | SwitchedToClientSideFiltering({contractName: string, addressCount: int, threshold: int})
  | SkippedInvalidAddress({contractName: string, contractAddress: Address.t})
  // A stored address (from the config or a resume) the address store refused
  // because the contract already has it.
  | SkippedStoredDuplicate({
      contractName: string,
      contractAddress: Address.t,
      registeredFromBlock: int,
      requestedFromBlock: int,
    })

type rollbackResult = {
  fetchState: t,
  // The registrations the prune dropped, for the storage that deletes their rows.
  rolledBackAddresses: array<AddressStore.rolledBackAddress>,
}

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

type makeParams = {
  startBlock: int,
  endBlock: option<int>,
  onEventRegistrations: array<eventRegistrationRecord>,
  maxAddrInPartition: int,
  chainId: ChainId.t,
  knownHeight: int,
  progressBlockNumber: int,
  onBlockRegistrations: array<blockRegistrationRecord>,
  onTransactionRegistrations: array<transactionRegistrationRecord>,
  blockLag: int,
  blockThrottle: int,
  firstEventBlock: option<int>,
  clientFilterAddressThreshold: option<int>,
  isResumed: bool,
  addressLengths: array<int>,
  addressContractIds: array<int>,
  addressRegistrationBlocks: array<int>,
}

@send
external makeNative: (
  Core.fetchStateCtor,
  makeParams,
  AddressStore.t,
  NodeJs.Buffer.t,
  notice => unit,
) => native = "make"
@send external maxChainConcurrencyNative: Core.fetchStateCtor => int = "maxChainConcurrency"
@send external snapshotNative: native => native = "snapshot"
@get external knownHeightNative: native => int = "knownHeight"
@get external blockLagNative: native => int = "blockLag"
@get external startBlockNative: native => int = "startBlock"
@get external endBlockNative: native => Nullable.t<int> = "endBlock"
@get external firstEventBlockNative: native => Nullable.t<int> = "firstEventBlock"
@get external contractRegisterBacklogNative: native => array<int> = "contractRegisterBacklog"
@send external setFirstEventBlockNative: (native, option<int>) => unit = "setFirstEventBlock"
@send external setBlockLagNative: (native, int) => unit = "setBlockLag"
@send external bufferBlockNumberNative: native => int = "bufferBlockNumber"
@send external highestFetchedBlockNative: native => int = "highestFetchedBlock"
@send external bufferReadyCountNative: (native, ChainBuffer.t, int) => int = "bufferReadyCount"
@send external hasReadyItemNative: (native, ChainBuffer.t, int) => bool = "hasReadyItem"
@send
external registerDynamicContractsNative: (
  native,
  AddressStore.t,
  option<int>,
  array<AddressStore.registration>,
  notice => unit,
) => unit = "registerDynamicContracts"
@send
external popContractRegisterBacklogNative: (native, array<int>) => unit =
  "popContractRegisterBacklog"
@send external partitionsCountNative: native => int = "partitionsCount"
@send
external rollbackNative: (native, AddressStore.t, int) => array<AddressStore.rolledBackAddress> =
  "rollback"
@send
external isActivelyIndexingNative: (native, ChainBuffer.t, int) => bool = "isActivelyIndexing"
@send external isFetchingAtHeadNative: native => bool = "isFetchingAtHead"
@send
external isReadyToEnterReorgThresholdNative: (native, int, ChainBuffer.t, int) => bool =
  "isReadyToEnterReorgThreshold"
@send
external getProgressPercentageNative: (native, ChainBuffer.t, int) => float =
  "getProgressPercentage"

// Most parallel in-flight queries a single chain may have at once, across all
// its partitions.
let maxChainConcurrency = () => Core.getAddon().fetchState->maxChainConcurrencyNative

let indexRegistrations = (registrations: array<'registration>, ~indexOf: 'registration => int) => {
  let byIndex = Utils.Map.make()
  registrations->Array.forEach(registration =>
    byIndex->Utils.Map.set(registration->indexOf, registration)->ignore
  )
  byIndex
}

/**
Instantiates a fetch state with partitions for initial addresses
*/
let make = (
  ~startBlock,
  ~endBlock,
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~addressStore: AddressStore.t,
  ~addressRows: AddressRows.seedRows,
  ~maxAddrInPartition,
  ~chainId: ChainId.t,
  ~onNotice: notice => unit,
  ~knownHeight,
  ~progressBlockNumber=startBlock - 1,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>=[],
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>=[],
  ~blockLag=0,
  ~blockThrottle=0,
  ~firstEventBlock=None,
  ~clientFilterAddressThreshold=None,
  ~isResumed=false,
): t => {
  let (addressBytes, addressLengths) = AddressRows.packBuffers(addressRows.addresses)
  let native = Core.getAddon().fetchState->makeNative(
    {
      startBlock,
      endBlock,
      onEventRegistrations: onEventRegistrations->Array.map((reg): eventRegistrationRecord => {
        index: reg.index,
        contractName: reg.eventConfig.contractName,
        dependsOnAddresses: reg.dependsOnAddresses,
        startBlock: reg.startBlock,
      }),
      maxAddrInPartition,
      chainId,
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
      addressLengths,
      addressContractIds: addressRows.contractIds,
      addressRegistrationBlocks: addressRows.registrationBlocks,
    },
    addressStore,
    addressBytes,
    onNotice,
  )
  {
    native,
    chainId,
    onEventRegistrationsByIndex: onEventRegistrations->indexRegistrations(~indexOf=(
      reg: Internal.onEventRegistration,
    ) => reg.index),
    onBlockRegistrationsByIndex: onBlockRegistrations->indexRegistrations(~indexOf=(
      reg: Internal.onBlockRegistration,
    ) => reg.index),
    onTransactionRegistrationsByIndex: onTransactionRegistrations->indexRegistrations(~indexOf=(
      reg: Internal.onTransactionRegistration,
    ) => reg.index),
  }
}

// A copy that later changes to this fetch state don't reach.
let snapshot = (fetchState: t) => {...fetchState, native: fetchState.native->snapshotNative}

let knownHeight = (fetchState: t) => fetchState.native->knownHeightNative
let blockLag = (fetchState: t) => fetchState.native->blockLagNative
let startBlock = (fetchState: t) => fetchState.native->startBlockNative
let endBlock = (fetchState: t) => fetchState.native->endBlockNative->Nullable.toOption
let firstEventBlock = (fetchState: t) => fetchState.native->firstEventBlockNative->Nullable.toOption
// Blocks holding an event a contractRegister runs on that hasn't run yet,
// ascending and unique.
let contractRegisterBacklog = (fetchState: t) => fetchState.native->contractRegisterBacklogNative

let setFirstEventBlock = (fetchState: t, ~firstEventBlock) => {
  fetchState.native->setFirstEventBlockNative(firstEventBlock)
  fetchState
}

let setBlockLag = (fetchState: t, ~blockLag) => {
  fetchState.native->setBlockLagNative(blockLag)
  fetchState
}

// The latest block whose items are all in the buffer: the lowest partition
// frontier, capped at the head, and below the lowest block whose
// contractRegister hasn't run.
let bufferBlockNumber = (fetchState: t) => fetchState.native->bufferBlockNumberNative

// The furthest any partition has fetched.
let highestFetchedBlock = (fetchState: t) => fetchState.native->highestFetchedBlockNative

// Items ready to build: the buffered rows and the block handler runs from the
// block after the processing position up to the ready frontier.
let bufferReadyCount = (fetchState: t, ~buffer: ChainBuffer.t, ~processingBlockNumber) =>
  fetchState.native->bufferReadyCountNative(buffer, processingBlockNumber)

let hasReadyItem = (fetchState: t, ~buffer, ~processingBlockNumber) =>
  fetchState.native->hasReadyItemNative(buffer, processingBlockNumber)

let registerDynamicContracts = (
  fetchState: t,
  ~addressStore: AddressStore.t,
  ~onNotice: notice => unit,
  // How far an in-flight open-ended query may end up claiming. Defaults to what
  // the fetch state knows.
  ~claimCeiling=?,
  // Registrations collected from contractRegister calls, in any order. May
  // contain duplicates: the store keeps each address's earliest registration.
  registrations: array<AddressStore.registration>,
) => {
  fetchState.native->registerDynamicContractsNative(
    addressStore,
    claimCeiling,
    registrations,
    onNotice,
  )
  fetchState
}

// The blocks a contractRegister run covered leave the backlog.
let popContractRegisterBacklog = (fetchState: t, ~blocks: array<int>) => {
  fetchState.native->popContractRegisterBacklogNative(blocks)
  fetchState
}

let partitionsCount = (fetchState: t) => fetchState.native->partitionsCountNative

/**
Rolls back fetch state to the given valid block.
Prunes the store first, then rebuilds partitions from it.
*/
let rollback = (
  fetchState: t,
  ~rolledBackAddressStore: AddressStore.t,
  ~targetBlockNumber,
): rollbackResult => {
  let rolledBackAddresses =
    fetchState.native->rollbackNative(rolledBackAddressStore, targetBlockNumber)
  {fetchState, rolledBackAddresses}
}

/**
* Returns a boolean indicating whether the fetch state is actively indexing
* used for comparing event queues in the chain manager
*/
let isActivelyIndexing = (fetchState: t, ~buffer: ChainBuffer.t, ~processingBlockNumber) =>
  fetchState.native->isActivelyIndexingNative(buffer, processingBlockNumber)

// True once the fetch frontier has reached the (lagged) head or endBlock,
// regardless of whether the buffer has been consumed yet.
let isFetchingAtHead = (fetchState: t) => fetchState.native->isFetchingAtHeadNative

// Frontier at (or within `tolerance` of) the lagged head with no processable
// items left: the moment the chain can cross into the reorg threshold.
let isReadyToEnterReorgThreshold = (
  ~tolerance,
  ~buffer: ChainBuffer.t,
  ~processingBlockNumber,
  fetchState: t,
) => fetchState.native->isReadyToEnterReorgThresholdNative(tolerance, buffer, processingBlockNumber)

// Lower progress percentage = further behind = higher priority.
let getProgressPercentage = (fetchState: t, ~buffer: ChainBuffer.t, ~processingBlockNumber) =>
  fetchState.native->getProgressPercentageNative(buffer, processingBlockNumber)
