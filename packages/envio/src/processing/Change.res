// A change a handler made, stamped with the block whose handlers made it. The
// write turns the block into its checkpoint id.
@tag("type")
type t<'entity> =
  | @as("SET") Set({entityId: EntityId.t, entity: 'entity, chainId: ChainId.t, blockNumber: int})
  | @as("DELETE") Delete({entityId: EntityId.t, chainId: ChainId.t, blockNumber: int})

@get
external getEntityId: t<'entity> => EntityId.t = "entityId"
@get
external getChainId: t<'entity> => ChainId.t = "chainId"
@get
external getBlockNumber: t<'entity> => int = "blockNumber"

// A row read from storage. Its block is below every block a chain can have
// written, so it always counts as written and never becomes history.
let loadedFromDbChainId = ChainId.fromInt(-1)
let loadedFromDbBlockNumber = -1

let isLoadedFromDb = (change: t<'entity>) => change->getBlockNumber === loadedFromDbBlockNumber

let isWritten = (change: t<'entity>, ~writtenBlocks: WrittenBlocks.t) =>
  writtenBlocks->WrittenBlocks.includes(
    ~chainId=change->getChainId,
    ~blockNumber=change->getBlockNumber,
  )

// One block leaves one change per entity in history: a later change of the
// same block replaces the earlier one.
let isSameBlock = (a: t<'entity>, b: t<'entity>) =>
  a->getBlockNumber === b->getBlockNumber && a->getChainId === b->getChainId
