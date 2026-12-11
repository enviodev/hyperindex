// The checkpoints one write creates, numbered when the write is drained: the
// rollback diff's first, then each block the batch covers in the order its
// handlers ran, each id following the committed frontier. Handlers stamp what
// they change with its block, and the write looks the block's id up here.

type batchColumns = {
  ids: array<Internal.checkpointId>,
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
  blockHashes: array<Null.t<string>>,
  eventsProcessed: array<int>,
}

type t = {
  diff: array<StorageClient.diffCheckpoint>,
  batch: batchColumns,
  // Every staged change looks its id up here, so the key is the block number
  // itself: a Map takes it without building a string.
  idByBlockByChain: dict<Map.t<int, Internal.checkpointId>>,
  frontier: Frontier.t,
  writtenBlocks: WrittenBlocks.t,
}

let make = (
  ~sequence: CheckpointSequence.t,
  ~committedFrontier: Frontier.t,
  ~diffBlocks: array<Runtime.chainBlock>,
  ~batch: Batch.t,
): t => {
  let cursor = sequence->CheckpointSequence.cursor(~frontier=committedFrontier)
  let idByBlockByChain = Dict.make()
  let frontier = Frontier.empty()
  let next = chainId => {
    let id = cursor->CheckpointSequence.next(~chainId)
    frontier->Frontier.set(chainId, id)
    id
  }
  let diff = diffBlocks->Array.map(({chainId, blockNumber}): StorageClient.diffCheckpoint => {
    chainId,
    checkpointId: next(chainId),
    blockNumber,
  })
  let writtenBlocks: WrittenBlocks.t = {
    blockByChain: Dict.make(),
    isRollbackDiffWritten: diff->Utils.Array.notEmpty,
  }
  let ids = batch.checkpointChainIds->Array.mapWithIndex((chainId, index) => {
    let blockNumber = batch.checkpointBlockNumbers->Array.getUnsafe(index)
    let idByBlock = switch idByBlockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(idByBlock) => idByBlock
    | None =>
      let idByBlock = Map.make()
      idByBlockByChain->ChainId.Dict.set(chainId, idByBlock)
      idByBlock
    }
    // No block comes twice: a batch takes whole blocks, and each batch starts
    // past the one before.
    let id = next(chainId)
    idByBlock->Map.set(blockNumber, id)
    writtenBlocks->WrittenBlocks.set(chainId, blockNumber)
    id
  })
  {
    diff,
    batch: {
      ids,
      chainIds: batch.checkpointChainIds,
      blockNumbers: batch.checkpointBlockNumbers,
      blockHashes: batch.checkpointBlockHashes,
      eventsProcessed: batch.checkpointEventsProcessed,
    },
    idByBlockByChain,
    frontier,
    writtenBlocks,
  }
}

let diff = (checkpoints: t) => checkpoints.diff
let batch = (checkpoints: t) => checkpoints.batch
let frontier = (checkpoints: t) => checkpoints.frontier
let writtenBlocks = (checkpoints: t) => checkpoints.writtenBlocks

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

let findIdOf = (checkpoints: t, ~scope: Internal.chainScope, ~chainId, ~block: ChangeBlock.t) =>
  switch block {
  | Block(blockNumber) =>
    checkpoints.idByBlockByChain
    ->ChainId.Dict.dangerouslyGetNonOption(chainId)
    ->Option.flatMap(idByBlock => idByBlock->Map.get(blockNumber))
  | RollbackDiff =>
    switch scope {
    | Chain(chainId) => checkpoints.diff->Array.find(diff => diff.chainId === chainId)
    | CrossChain => checkpoints.diff->Array.at(-1)
    }->Option.map(diff => diff.checkpointId)
  | LoadedFromDb => None
  }
