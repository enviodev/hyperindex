// A batch the runtime built in Rust, as handlers run it and its changes are
// staged.

type chainAfterBatch = Runtime.progressedChain

type t = {
  totalBatchSize: int,
  items: array<Internal.item>,
  progressedChainsById: dict<chainAfterBatch>,
  // The blocks the batch covers, as unnest-like columns in the order their
  // handlers run, each with the checkpoint its rows are staged at.
  checkpointIds: array<Internal.checkpointId>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  // Logs the block carries: one log matched to several registrations is one
  // event, however many items it made.
  checkpointEventsProcessed: array<int>,
  // Set when the batch carries a rollback: the checkpoint each chain it moved
  // stamps its restored rows with.
  diffCheckpoints: array<Runtime.diffCheckpoint>,
  // Every staged change looks its id up here, so the key is the block number
  // itself: a Map takes it without building a string.
  idByBlockByChain: dict<Map.t<int, Internal.checkpointId>>,
}

let make = (
  ~totalBatchSize,
  ~items,
  ~progressedChainsById,
  ~checkpointIds: array<Internal.checkpointId>,
  ~checkpointChainIds: array<ChainId.t>,
  ~checkpointBlockNumbers: array<int>,
  ~checkpointEventsProcessed,
  ~diffCheckpoints,
): t => {
  let idByBlockByChain = Dict.make()
  checkpointChainIds->Array.forEachWithIndex((chainId, index) => {
    let idByBlock = switch idByBlockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(idByBlock) => idByBlock
    | None =>
      let idByBlock = Map.make()
      idByBlockByChain->ChainId.Dict.set(chainId, idByBlock)
      idByBlock
    }
    idByBlock->Map.set(
      checkpointBlockNumbers->Array.getUnsafe(index),
      checkpointIds->Array.getUnsafe(index),
    )
  })
  {
    totalBatchSize,
    items,
    progressedChainsById,
    checkpointIds,
    checkpointChainIds,
    checkpointBlockNumbers,
    checkpointEventsProcessed,
    diffCheckpoints,
    idByBlockByChain,
  }
}

// A chain's diff rows take the checkpoint of the chain's diff. A cross-chain
// row exists only under one shared sequence, where the diff's ids were handed
// out in one run and the row takes the last of them.
let checkpointIdOf = (batch: t, ~scope: Internal.chainScope, ~chainId, ~block: ChangeBlock.t) =>
  switch block {
  | Block(blockNumber) =>
    switch batch.idByBlockByChain
    ->ChainId.Dict.dangerouslyGetNonOption(chainId)
    ->Option.flatMap(idByBlock => idByBlock->Map.get(blockNumber)) {
    | Some(id) => id
    | None =>
      JsError.throwWithMessage(
        `Internal error: block ${blockNumber->Int.toString} of chain ${chainId->ChainId.toString} has changes to stage but no checkpoint in the batch.`,
      )
    }
  | RollbackDiff =>
    switch switch scope {
    | Chain(chainId) => batch.diffCheckpoints->Array.find(diff => diff.chainId === chainId)
    | CrossChain => batch.diffCheckpoints->Array.at(-1)
    } {
    | Some(diff) => diff.checkpointId
    | None =>
      JsError.throwWithMessage(
        "Internal error: a rollback restored rows for a chain its diff never moved.",
      )
    }
  | LoadedFromDb =>
    JsError.throwWithMessage("Internal error: a row read from storage is never written back.")
  }
