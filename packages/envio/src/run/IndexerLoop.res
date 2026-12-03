// The indexer run loop: it owns scheduling and wires the operation modules
// together. Each operation (ChainFetching, BatchProcessing, Rollback) is handed
// the schedule* effects it needs to re-enter the loop; this is the only module
// that knows how they connect. State and its transitions live in IndexerState.

// Fire-and-forget an async step. Every launchable owns a try/catch that routes
// failures to errorExit, so there's no rejection to swallow here.
@inline
let launch = (state: IndexerState.t, work: unit => promise<unit>) =>
  if !(state->IndexerState.isStopped) {
    work()->Promise.ignore
  }

// Kick off the indexer loops. The schedule* effects are mutually recursive
// (fetch kicks process/rollback, which kick fetch again), so they're defined as
// one `let rec` block and threaded into the operations as the only way back in.
let start = (state: IndexerState.t) => {
  let runtime = HandlerRuntime.make(state)

  // Planning marks queries in flight, so nothing is planned while a reorg is
  // resolved: a query planned then would never be sent, and the rollback
  // would find it still in flight. The rollback schedules a fetch once done.
  let rec scheduleFetch = () =>
    if !(state->IndexerState.isResolvingReorg) {
      launch(state, () =>
        state
        ->IndexerState.crossChainState
        ->CrossChainState.checkAndFetch(~dispatchChain=(~chainId, ~action) =>
          ChainFetching.fetchChain(
            state,
            chainId,
            ~action,
            ~stateId=state->IndexerState.epoch,
            ~scheduleFetch,
            ~scheduleProcessing,
            ~scheduleRollback,
            ~scheduleContractRegister,
          )
        )
      )
    }
  and scheduleProcessing = () =>
    launch(state, () =>
      BatchProcessing.startProcessing(state, ~runtime, ~scheduleFetch, ~scheduleRollback)
    )
  // At most one run in flight per chain; a run drains the backlog and kicks
  // fetching and processing after each pass.
  and scheduleContractRegister = chainId =>
    launch(state, () =>
      ContractRegistration.drainChain(
        state,
        ~chainId,
        ~runtime,
        ~scheduleFetch,
        ~scheduleProcessing,
      )
    )
  and scheduleRollback = () =>
    launch(state, () =>
      Rollback.rollback(
        state,
        ~scheduleFetch,
        ~scheduleProcessing,
        ~scheduleRollback,
        ~scheduleContractRegister,
      )
    )

  // Resuming already ready means the FinalizingIndexes phase is behind us and
  // won't run again, so this is the only pass that can restore an index the
  // database lost while the indexer was down.
  if state->IndexerState.isRealtime {
    launch(state, () => FinalizeBackfill.repairSchemaIndexes(state))
  }

  state->IndexerState.bindScheduleProcessing(scheduleProcessing)

  scheduleFetch()
  scheduleProcessing()
}
