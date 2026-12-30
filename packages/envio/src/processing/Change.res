// A change a handler made, stamped with the block whose handlers made it. The
// write turns the block into its checkpoint id.
@tag("type")
type t<'entity> =
  | @as("SET")
  Set({
      entityId: EntityId.t,
      entity: 'entity,
      chainId: ChainId.t,
      block: ChangeBlock.t,
    })
  | @as("DELETE") Delete({entityId: EntityId.t, chainId: ChainId.t, block: ChangeBlock.t})

@get
external getEntityId: t<'entity> => EntityId.t = "entityId"
// The chain of a `Block`, or the one whose rollback made a `RollbackDiff`. A
// `LoadedFromDb` row carries `noChainId`, which nothing reads.
@get
external getChainId: t<'entity> => ChainId.t = "chainId"
@get
external getBlock: t<'entity> => ChangeBlock.t = "block"

let noChainId = ChainId.fromInt(-1)

let isLoadedFromDb = (change: t<'entity>) => change->getBlock === LoadedFromDb

let isWritten = (change: t<'entity>, ~writtenBlocks: WrittenBlocks.t) =>
  writtenBlocks->WrittenBlocks.includes(~chainId=change->getChainId, ~block=change->getBlock)

// One block leaves one change per entity in history: a later change of the
// same block replaces the earlier one.
let isSameBlock = (a: t<'entity>, b: t<'entity>) =>
  a->getBlock === b->getBlock && a->getChainId === b->getChainId
