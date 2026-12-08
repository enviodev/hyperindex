let pageOf = (items: array<Internal.item>, ~ecosystem=Ecosystem.Evm) =>
  BufferPage.fromItems(items, ~blocks=[], ~ecosystem)

// Merges the page into `buffer` and builds every item of blocks `[fromBlock,
// maxBlock]` the way a batch does: matched, decoded and joined.
let buildAll = async (
  page,
  ~buffer,
  ~context: StoredItems.context,
  ~fromBlock=0,
  ~maxBlock=1_000_000_000,
) => {
  let _ = buffer->ChainBuffer.mergePage(page, ~reorgThreshold=0, ~reportOnly=true)
  let built = await buffer->ChainBuffer.buildHandlerItems(
    ~fromBlock,
    ~maxBlock,
    ~targetItems=1_000_000_000,
  )
  built->StoredItems.read(~context)
}

// A buffer for items built in JS, whose registrations select the fields
// their masks say.
let decodedBuffer = (
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~ecosystem=Ecosystem.Evm,
) =>
  Core.getAddon().chainBuffer->ChainBuffer.make(
    {
      registrations: ChainBuffer.emptyRegistrations(ecosystem),
      shouldChecksum: false,
      contractRegisterIndexes: [],
      blockHandlers: [],
      transactionMasks: onEventRegistrations->Array.map(registration =>
        registration.fieldSelection.transactionMask
      ),
      eventBlockMasks: onEventRegistrations->Array.map(registration =>
        registration.fieldSelection.blockMask
      ),
      transactionRegistrations: [],
    },
    TestAddresses.storeOf(~contracts=[], ~addresses=[]),
  )

// A chain's buffer over these registrations and addresses, built the way
// `ChainState` builds it: what a source reads its registrations from.
let forChain = (
  ~ecosystem=Ecosystem.Evm,
  ~onEventRegistrations: array<'registration>,
  ~onBlockRegistrations=[],
  ~addressStore,
  ~shouldChecksum=false,
) =>
  ChainBuffer.makeForChain(
    ~ecosystem,
    ~onEventRegistrations=onEventRegistrations->(
      Utils.magic: array<'registration> => array<Internal.onEventRegistration>
    ),
    ~onBlockRegistrations,
    ~shouldChecksum,
    ~addressStore,
  )
