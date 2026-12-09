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
  let writtenBlocks = WrittenBlocks.make()
  let assign = (~chainId, ~blockNumber) => {
    let idByBlock = switch idByBlockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(idByBlock) => idByBlock
    | None =>
      let idByBlock = Map.make()
      idByBlockByChain->ChainId.Dict.set(chainId, idByBlock)
      idByBlock
    }

    // A block's changes take one id: a second checkpoint for it would leave
    // some of them under an id their history no longer points at.
    if idByBlock->Map.has(blockNumber) {
      JsError.throwWithMessage(
        `Internal error: block ${blockNumber->Int.toString} of chain ${chainId->ChainId.toString} has two checkpoints in one write.`,
      )
    }
    let id = cursor->CheckpointSequence.next(~chainId)
    idByBlock->Map.set(blockNumber, id)
    frontier->Frontier.set(chainId, id)
    writtenBlocks->WrittenBlocks.set(chainId, blockNumber)
    id
  }
  let diff = diffBlocks->Array.map(({chainId, blockNumber}): StorageClient.diffCheckpoint => {
    chainId,
    checkpointId: assign(~chainId, ~blockNumber),
    blockNumber,
  })
  let ids =
    batch.checkpointChainIds->Array.mapWithIndex((chainId, index) =>
      assign(~chainId, ~blockNumber=batch.checkpointBlockNumbers->Array.getUnsafe(index))
    )
  // A chain's progress can pass its last checkpoint: its blocks up to there
  // are written once the write commits, with or without changes.
  batch.progressedChainsById->Utils.Dict.forEach(chain =>
    writtenBlocks->WrittenBlocks.set(
      chain.chainId,
      Pervasives.max(writtenBlocks->WrittenBlocks.get(chain.chainId), chain.progressBlockNumber),
    )
  )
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

let idOf = (checkpoints: t, ~chainId, ~blockNumber): Internal.checkpointId =>
  switch checkpoints.idByBlockByChain
  ->ChainId.Dict.dangerouslyGetNonOption(chainId)
  ->Option.flatMap(idByBlock => idByBlock->Map.get(blockNumber)) {
  | Some(id) => id
  | None =>
    JsError.throwWithMessage(
      `Internal error: block ${blockNumber->Int.toString} of chain ${chainId->ChainId.toString} has changes to write but no checkpoint in the write.`,
    )
  }
