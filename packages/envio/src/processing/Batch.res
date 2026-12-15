// A batch the runtime built in Rust, as handlers run it and storage writes it.

type chainAfterBatch = Runtime.progressedChain

type t = {
  totalBatchSize: int,
  items: array<Internal.item>,
  progressedChainsById: dict<chainAfterBatch>,
}
