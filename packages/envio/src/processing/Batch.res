// A batch the runtime built in Rust, as handlers run it and its changes are
// staged.

type chainAfterBatch = Runtime.progressedChain

type t = {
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

let checkpointIdOf = (batch: t, ~chainId, ~block: ChangeBlock.t) =>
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
    switch batch.diffCheckpoints->Array.find(diff => diff.chainId === chainId) {
    | Some(diff) => diff.checkpointId
    | None =>
      JsError.throwWithMessage(
        "Internal error: an onRollback delivery is for a chain the rollback never moved.",
      )
    }
  | LoadedFromDb =>
    JsError.throwWithMessage("Internal error: a row read from storage is never written back.")
  }
