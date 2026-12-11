// A batch the runtime built in Rust, as handlers run it and storage writes it.

type chainAfterBatch = Runtime.progressedChain

type t = {
  totalBatchSize: int,
  items: array<Internal.item>,
  progressedChainsById: dict<chainAfterBatch>,
  // Whether the batch's rows get history. Writes never merge across a change in
  // it, so a single write can't mix the two.
  history: HistoryPolicy.t,
  // The blocks the batch covers, as unnest-like columns in the order their
  // handlers run: each becomes a checkpoint when the batch is written.
  checkpointChainIds: array<ChainId.t>,
  checkpointBlockNumbers: array<int>,
  checkpointBlockHashes: array<Null.t<string>>,
  // Logs the block carries: one log matched to several registrations is one
  // event, however many items it made.
  checkpointEventsProcessed: array<int>,
  // One per batch drained into this one that registered an address.
  registeredAddresses: array<AddressRows.registered>,
}
