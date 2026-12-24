// What storage holds of the changes this thread made: the last block of each
// chain whose changes are in it, and the chains whose latest rollback's diff is.
// Of a chain it doesn't name, nothing.
type t = {
  blockByChain: dict<int>,
  rollbackDiffWrittenFor: array<ChainId.t>,
}

let nothingWritten = -1

let make = (): t => {blockByChain: Dict.make(), rollbackDiffWrittenFor: []}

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
  | RollbackDiff => writtenBlocks.rollbackDiffWrittenFor->Array.includes(chainId)
  | Block(blockNumber) => blockNumber <= writtenBlocks->get(chainId)
  }

let mergeMax = (a: t, b: t): t => {
  blockByChain: Utils.Dict.mergeWith(a.blockByChain, b.blockByChain, Pervasives.max),
  rollbackDiffWrittenFor: a.rollbackDiffWrittenFor->Array.concat(
    b.rollbackDiffWrittenFor->Array.filter(chainId =>
      !(a.rollbackDiffWrittenFor->Array.includes(chainId))
    ),
  ),
}

// A rollback moves a chain back to the block it left it on, and its diff is
// not written until the write that carries it commits.
let rollBack = (writtenBlocks: t, ~to: array<Runtime.chainBlock>): t => {
  let blockByChain = writtenBlocks.blockByChain->Dict.copy
  to->Array.forEach(({chainId, blockNumber}) =>
    blockByChain->ChainId.Dict.set(chainId, blockNumber)
  )
  {
    blockByChain,
    rollbackDiffWrittenFor: writtenBlocks.rollbackDiffWrittenFor->Array.filter(chainId =>
      !(to->Array.some(rolledBack => rolledBack.chainId === chainId))
    ),
  }
}
