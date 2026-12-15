// The checkpoint each change of a write is stamped with, as the write numbered
// them in Rust: the rollback diff's, then each block the write's batches
// cover. Handlers stamp what they change with its block, and staging looks the
// block's id up here.

type t = {
  diff: array<Runtime.diffCheckpoint>,
  // Every staged change looks its id up here, so the key is the block number
  // itself: a Map takes it without building a string.
  idByBlockByChain: dict<Map.t<int, Internal.checkpointId>>,
}

let make = (
  ~checkpoints as {ids, chainIds, blockNumbers}: Runtime.writeCheckpoints,
  ~diffCheckpoints: array<Runtime.diffCheckpoint>,
): t => {
  let idByBlockByChain = Dict.make()
  chainIds->Array.forEachWithIndex((chainId, index) => {
    let idByBlock = switch idByBlockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(idByBlock) => idByBlock
    | None =>
      let idByBlock = Map.make()
      idByBlockByChain->ChainId.Dict.set(chainId, idByBlock)
      idByBlock
    }
    idByBlock->Map.set(blockNumbers->Array.getUnsafe(index), ids->Array.getUnsafe(index))
  })
  {diff: diffCheckpoints, idByBlockByChain}
}

let idOf = (checkpoints: t, ~scope: Internal.chainScope, ~chainId, ~block: ChangeBlock.t) =>
  switch block {
  | Block(blockNumber) =>
    switch checkpoints.idByBlockByChain
    ->ChainId.Dict.dangerouslyGetNonOption(chainId)
    ->Option.flatMap(idByBlock => idByBlock->Map.get(blockNumber)) {
    | Some(id) => id
    | None =>
      JsError.throwWithMessage(
        `Internal error: block ${blockNumber->Int.toString} of chain ${chainId->ChainId.toString} has changes to write but no checkpoint in the write.`,
      )
    }
  // A chain's diff rows take the checkpoint of the chain's diff. A cross-chain
  // row exists only under one shared sequence, where the diff's ids were handed
  // out in one run and the row takes the last of them.
  | RollbackDiff =>
    switch switch scope {
    | Chain(chainId) => checkpoints.diff->Array.find(diff => diff.chainId === chainId)
    | CrossChain => checkpoints.diff->Array.at(-1)
    } {
    | Some({checkpointId}) => checkpointId
    | None =>
      JsError.throwWithMessage(
        "Internal error: a rollback restored rows for a chain its diff never moved.",
      )
    }
  | LoadedFromDb =>
    JsError.throwWithMessage("Internal error: a row read from storage is never written back.")
  }
