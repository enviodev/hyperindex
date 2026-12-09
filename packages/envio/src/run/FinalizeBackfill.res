// The FinalizingIndexes phase, which the runtime enters when the chains this
// process drives have caught up, with processing already paused: pending
// writes are flushed, then storage builds every index the schema promises for
// those chains and, once they all verify, commits their `ready_at`. A failure
// part-way leaves the indexes built so far in place and stops the indexer; the
// retry only owes what's left. Either way a chain never reports ready with an
// index the schema promised for it still missing.
//
// A chain's rows live in a partition of its own, so this touches nothing another
// `envio start --chain` process is indexing and never waits on one.

// The answer with the committed `ready_at`, or None when a failed write kept it
// from being committed: that would claim progress that isn't durable. The
// failure already surfaced through onError and stopped the indexer, which
// takes no answer. A reorg that landed during the flush parks a rollback that
// rewinds what the indexer caught up to, so nothing is committed and the
// indexer finalizes again once it has caught up after the rollback.
let run = async (state: IndexerState.t, ~chainIds) => {
  await Writing.flush(state)
  if state->IndexerState.hasFailedWrite {
    None
  } else if state->IndexerState.isResolvingReorg {
    Some(Runtime.Finalized({}))
  } else {
    let readyAt = Date.make()
    await (state->IndexerState.storage).finalizeBackfill(~chainIds, ~readyAt)
    Some(Runtime.Finalized({readyAt: readyAt->Date.getTime}))
  }
}

// An indexer resumed already ready never reaches `run`, so nothing above would
// notice an index the schema promises being dropped or invalidated while it was
// down. `ensureQueryIndexes` only covers what a getWhere actually asks for.
// Best-effort and not awaited: indexing is already live and correct without
// the index, just slower.
let repairSchemaIndexes = (state: IndexerState.t) =>
  (state->IndexerState.storage).ensureSchemaIndexes(~chainIds=state->IndexerState.chainIds)
