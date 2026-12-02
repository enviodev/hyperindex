// The indexer run loop: it owns scheduling and wires the operation modules
// together. Each operation (BatchProcessing, Rollback, ContractRegistration) is
// handed the schedule* effects it needs to re-enter the loop, and the fetch loop,
// which runs in Rust, says what it sets off through the events handled below;
// this is the only module that knows how they connect. State and its
// transitions live in IndexerState.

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
  let rec scheduleFetch = () =>
    if !(state->IndexerState.isStopped) {
      state->IndexerState.scheduleFetch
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
  state->IndexerState.bindFetchEvents(event =>
    switch event {
    | ScheduleProcessing => scheduleProcessing()
    | ScheduleContractRegister({chainId}) => scheduleContractRegister(chainId->ChainId.fromInt)
    | StageMetadata => ChainMetadata.stage(state)
    | ReorgDetected({chainId, blockNumber, rollback}) =>
      let chainId = chainId->ChainId.fromInt
      state->IndexerState.getChainState(~chainId)->ChainState.recordReorgDetected(~blockNumber)
      if rollback {
        // Fetching already paused and dropped its in-flight queries. Restore
        // each events-processed counter: the previous, uncommitted rollback
        // subtracted from all chains, so undo that before the new rollback
        // subtracts again.
        let eventsProcessedDiffByChain = switch state->IndexerState.rollbackState {
        | RollbackReady({eventsProcessedDiffByChain}) => Some(eventsProcessedDiffByChain)
        | _ => None
        }
        state
        ->IndexerState.chainStates
        ->Utils.Dict.forEach(cs =>
          cs->ChainState.prepareReorg(
            ~eventsProcessedDiff=switch eventsProcessedDiffByChain {
            | Some(byChain) =>
              byChain->ChainId.Dict.dangerouslyGetNonOption((cs->ChainState.chainConfig).id)
            | None => None
            },
          )
        )
        state->IndexerState.beginReorg(~chainId, ~blockNumber)
        // Advances synchronously to FindingReorgDepth, so a concurrent rollback
        // kick (eg from the processing loop quiescing) collapses into this one.
        scheduleRollback()
      }
    | Failed({message, cause}) =>
      IndexerState.errorExit(
        state,
        JsError.make(cause->Option.getOr(message))
        ->(Utils.magic: JsError.t => exn)
        ->ErrorHandling.make(~logger=state->IndexerState.logger, ~msg=message),
      )
    }
  )

  scheduleFetch()
  scheduleProcessing()
}
