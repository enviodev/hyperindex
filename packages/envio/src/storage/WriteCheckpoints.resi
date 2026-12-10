// The checkpoints one write creates. Built only by `make`, so the diff, the
// batch's columns, the id lookup and the frontier always describe the same ids.
type t

// The batch's checkpoints as columns of one length, in id order.
type batchColumns = {
  ids: array<Internal.checkpointId>,
  chainIds: array<ChainId.t>,
  blockNumbers: array<int>,
  blockHashes: array<Null.t<string>>,
  eventsProcessed: array<int>,
}

// Numbers the rollback diff's blocks, then the batch's, each id following the
// committed frontier.
let make: (
  ~sequence: CheckpointSequence.t,
  ~committedFrontier: Frontier.t,
  ~diffBlocks: array<Runtime.chainBlock>,
  ~batch: Batch.t,
) => t

// The rollback diff's checkpoints, one per chain the rollback moved.
let diff: t => array<StorageClient.diffCheckpoint>
let batch: t => batchColumns
// Where the write leaves each chain's sequence.
let frontier: t => Frontier.t
// The last block of each chain with a checkpoint in the write. Every change
// sits at a block that has one, so this is how far each chain's changes are
// written once the write commits.
let writtenBlocks: t => WrittenBlocks.t

// The id of a block's checkpoint. Throws for a block the write has none for.
let idOf: (t, ~chainId: ChainId.t, ~blockNumber: int) => Internal.checkpointId
