// A chain's fetch state lives in Rust (`cli/src/fetching/`), inside the chain's
// `ChainFetch`. This module keeps what ReScript still spells out about it: the
// selection a query hands a source, the notices it raises, and the parameters
// it is made from. Rust holds the registrations as the plain records it reads
// and names them by index.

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

@send external maxChainConcurrencyNative: Core.chainFetchCtor => int = "maxChainConcurrency"

// Most parallel in-flight queries a single chain may have at once, across all
// its partitions.
let maxChainConcurrency = () => Core.getAddon().chainFetch->maxChainConcurrencyNative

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

type params = {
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

// What a chain's fetch state is made from, and the chain's stored addresses
// packed into one buffer for Rust to seed the address store with.
let params = (
  ~startBlock,
  ~endBlock,
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~addressRows: AddressRows.seedRows,
  ~maxAddrInPartition,
  ~chainId: ChainId.t,
  ~knownHeight,
  ~progressBlockNumber,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>,
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  ~blockLag,
  ~blockThrottle,
  ~firstEventBlock,
  ~clientFilterAddressThreshold,
  ~isResumed,
): (params, NodeJs.Buffer.t) => {
  let (addressBytes, addressLengths) = AddressRows.packBuffers(addressRows.addresses)
  (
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
    addressBytes,
  )
}
