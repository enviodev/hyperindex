// The FinalizingIndexes phase's storage steps. The runtime enters the phase
// when the chains this process drives have caught up, with processing paused:
// it flushes pending writes, asks for `buildSchemaIndexes`, then for
// `setReadyAt`, and drops the phase if a reorg lands before the stamp. A
// failure part-way leaves the indexes built so far in place and stops the
// indexer; the retry only owes what's left. Either way a chain never reports
// ready with an index the schema promised for it still missing.
//
// A chain's rows live in a partition of its own, so this touches nothing another
// `envio start --chain` process is indexing and never waits on one.

let buildSchemaIndexes = async (state: HostState.t, ~chainIds) => {
  await (state->HostState.storage).buildSchemaIndexes(~chainIds)
  Some(Runtime.Done())
}

// The answer with the committed `ready_at`.
let setReadyAt = async (state: HostState.t, ~chainIds) => {
  let readyAt = Date.make()
  await (state->HostState.storage).setReadyAt(~chainIds, ~readyAt)
  Some(Runtime.ReadyAt({readyAt: readyAt->Date.getTime}))
}

// An indexer resumed already ready never reaches `buildSchemaIndexes`, so
// nothing above would notice an index the schema promises being dropped or
// invalidated while it was down. `ensureQueryIndexes` only covers what a
// getWhere actually asks for. Best-effort and not awaited: indexing is already
// live and correct without the index, just slower.
let repairSchemaIndexes = (state: HostState.t) =>
  (state->HostState.storage).ensureSchemaIndexes(~chainIds=state->HostState.chainIds)
