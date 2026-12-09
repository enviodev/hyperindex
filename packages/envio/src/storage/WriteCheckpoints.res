// The checkpoints one write creates, numbered when the write is drained: the
// rollback diff's first, then each block the batch covers in the order its
// handlers ran, each id following the committed frontier. Handlers stamp what
// they change with its block, and the write looks the block's id up here.
type t = {
  // Unnest-like, in id order.
  ids: array<Internal.checkpointId>,
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
  blockHashes: array<Null.t<string>>,
  eventsProcessed: array<int>,
  // How many leading checkpoints are the rollback diff's.
  diffCount: int,
  // Every staged change looks its id up here, so the key is the block number
  // itself: a Map takes it without building a string.
  idByBlockByChain: dict<Map.t<int, Internal.checkpointId>>,
  // Where the write leaves each chain's sequence.
  frontier: Frontier.t,
  // How far each chain's changes are written once the write commits: the
  // batch's progress, which can pass its last checkpoint, and the diff's block.
  writtenBlocks: WrittenBlocks.t,
}

let make = (
  ~sequence: CheckpointSequence.t,
  ~committedFrontier: Frontier.t,
  ~diffBlocks: array<Runtime.chainBlock>,
  ~batch: Batch.t,
): t => {
  let cursor = sequence->CheckpointSequence.cursor(~frontier=committedFrontier)
  let ids = []
  let chainIds = []
  let blockNumbers = []
  let blockHashes = []
  let eventsProcessed = []
  let idByBlockByChain = Dict.make()
  let frontier = Frontier.empty()
  let writtenBlocks = WrittenBlocks.make()
  let add = (~chainId, ~blockNumber, ~blockHash, ~events) => {
    let id = cursor->CheckpointSequence.next(~chainId)
    ids->Array.push(id)
    chainIds->Array.push(chainId)
    blockNumbers->Array.push(blockNumber)
    blockHashes->Array.push(blockHash)
    eventsProcessed->Array.push(events)
    let idByBlock = switch idByBlockByChain->ChainId.Dict.dangerouslyGetNonOption(chainId) {
    | Some(idByBlock) => idByBlock
    | None =>
      let idByBlock = Map.make()
      idByBlockByChain->ChainId.Dict.set(chainId, idByBlock)
      idByBlock
    }
    idByBlock->Map.set(blockNumber, id)
    frontier->Frontier.set(chainId, id)
    writtenBlocks->WrittenBlocks.set(chainId, blockNumber)
  }
  diffBlocks->Array.forEach(({chainId, blockNumber}) =>
    add(~chainId, ~blockNumber, ~blockHash=Null.null, ~events=0)
  )
  batch.checkpointChainIds->Array.forEachWithIndex((chainId, index) =>
    add(
      ~chainId,
      ~blockNumber=batch.checkpointBlockNumbers->Array.getUnsafe(index),
      ~blockHash=batch.checkpointBlockHashes->Array.getUnsafe(index),
      ~events=batch.checkpointEventsProcessed->Array.getUnsafe(index),
    )
  )
  batch.progressedChainsById->Utils.Dict.forEach(chain =>
    writtenBlocks->WrittenBlocks.set(
      chain.chainId,
      Pervasives.max(writtenBlocks->WrittenBlocks.get(chain.chainId), chain.progressBlockNumber),
    )
  )
  {
    ids,
    chainIds,
    blockNumbers,
    blockHashes,
    eventsProcessed,
    diffCount: diffBlocks->Array.length,
    idByBlockByChain,
    frontier,
    writtenBlocks,
  }
}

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
