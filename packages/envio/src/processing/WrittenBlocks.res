// What storage holds: the last block of each chain whose changes are in it, and
// whether the pending rollback's diff is. A chain it doesn't name has written
// nothing.
type t = {
  blockByChain: dict<int>,
  isRollbackDiffWritten: bool,
}

let nothingWritten = -1

let make = (): t => {blockByChain: Dict.make(), isRollbackDiffWritten: false}

let fromEntries = (entries: array<(ChainId.t, int)>): t => {
  let writtenBlocks = make()
  entries->Array.forEach(((chainId, blockNumber)) =>
    writtenBlocks.blockByChain->ChainId.Dict.set(chainId, blockNumber)
  )
  writtenBlocks
}

let get = (writtenBlocks: t, chainId): int =>
  switch writtenBlocks.blockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
  | Some(blockNumber) => blockNumber
  | None => nothingWritten
  }

let includes = (writtenBlocks: t, ~chainId, ~block: ChangeBlock.t) =>
  switch block {
  | LoadedFromDb => true
  | RollbackDiff => writtenBlocks.isRollbackDiffWritten
  | Block(blockNumber) => blockNumber <= writtenBlocks->get(chainId)
  }

// As Rust, which keeps the run's own, sends it.
let fromRuntime = ({chainIds, blockNumbers, isRollbackDiffWritten}: Runtime.writtenBlocks): t => {
  let blockByChain = Dict.make()
  chainIds->Array.forEachWithIndex((chainId, index) =>
    blockByChain->ChainId.Dict.set(chainId, blockNumbers->Array.getUnsafe(index))
  )
  {blockByChain, isRollbackDiffWritten}
}

// A rollback moves a chain back to the block it left it on, and its diff is
// not written until the write that carries it commits.
let rollBack = (writtenBlocks: t, ~to: array<Runtime.chainBlock>): t => {
  let blockByChain = writtenBlocks.blockByChain->Dict.copy
  to->Array.forEach(({chainId, blockNumber}) =>
    blockByChain->ChainId.Dict.set(chainId, blockNumber)
  )
  {blockByChain, isRollbackDiffWritten: false}
}
