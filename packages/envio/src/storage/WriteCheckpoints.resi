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
// The last block of each chain with a checkpoint in the write, and whether it
// carries a rollback's diff. Every block a change sits at has a checkpoint, so
// this is what the write leaves written once it commits.
let writtenBlocks: t => WrittenBlocks.t

// The checkpoint a change in `scope` is written with: its block's, or for a
// rollback's row the diff's. Throws for a change the write has none for.
let idOf: (
  t,
  ~scope: Internal.chainScope,
  ~chainId: ChainId.t,
  ~block: ChangeBlock.t,
) => Internal.checkpointId

// The same, or None for a change the write has no checkpoint for: one of a
// later block than the write takes.
let findIdOf: (
  t,
  ~scope: Internal.chainScope,
  ~chainId: ChainId.t,
  ~block: ChangeBlock.t,
) => option<Internal.checkpointId>
