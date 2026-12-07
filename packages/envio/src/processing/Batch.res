// A batch the runtime built in Rust, as handlers run it and storage writes it.

type chainAfterBatch = {
  chainId: ChainId.t,
  batchSize: int,
  progressBlockNumber: int,
  // Timestamp of `progressBlockNumber` itself, never of a lower block, so it
  // measures how far behind chain time the committed progress is. `None` when
  // the source didn't return that block's header - during backfill it only
  // returns blocks carrying items, and an SVM slot may have produced no block
  // at all.
  progressBlockTime: option<int>,
  sourceBlockNumber: int,
  totalEventsProcessed: float,
  isProgressAtHeadWhenBatchCreated: bool,
}

type t = {
  totalBatchSize: int,
  items: array<Internal.item>,
  progressedChainsById: dict<chainAfterBatch>,
  // Whether the batch's rows get history. Writes never merge across a change in
  // it, so a single write can't mix the two.
  history: HistoryPolicy.t,
  // Unnest-like checkpoint fields:
  checkpointIds: array<bigint>,
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  checkpointBlockHashes: array<Null.t<string>>,
  // Items the checkpoint carries, which is what indexes `items`.
  checkpointItemsCount: array<int>,
  // Logs the checkpoint carries: one log matched to several registrations is one
  // event, however many items it made.
  checkpointEventsProcessed: array<int>,
  registeredAddresses: array<AddressRows.staged>,
}

// Where the batch leaves each chain it handed ids to. Ids ascend within a
// chain, so the last one seen per chain is its highest.
let checkpointFrontier = (batch: t): Frontier.t => {
  let frontier = Frontier.empty()
  batch.checkpointChainIds->Array.forEachWithIndex((chainId, index) =>
    frontier->Frontier.set(chainId, batch.checkpointIds->Array.getUnsafe(index))
  )
  frontier
}
