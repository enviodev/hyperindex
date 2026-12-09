// The last block of each chain whose changes are in storage. A chain it doesn't
// name has written nothing.
type t = dict<int>

let nothingWritten = -1

let make = (): t => Dict.make()

let fromEntries = (entries: array<(ChainId.t, int)>): t => {
  let writtenBlocks = make()
  entries->Array.forEach(((chainId, blockNumber)) =>
    writtenBlocks->ChainId.Dict.set(chainId, blockNumber)
  )
  writtenBlocks
}

let get = (writtenBlocks: t, chainId): int =>
  switch writtenBlocks->ChainId.Dict.dangerouslyGetNonOption(chainId) {
  | Some(blockNumber) => blockNumber
  | None => nothingWritten
  }

let set = (writtenBlocks: t, chainId, blockNumber) =>
  writtenBlocks->ChainId.Dict.set(chainId, blockNumber)

let includes = (writtenBlocks: t, ~chainId, ~blockNumber) =>
  blockNumber <= writtenBlocks->get(chainId)

let mergeMax = (a: t, b: t): t => Utils.Dict.mergeWith(a, b, Pervasives.max)
