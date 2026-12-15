// What ReScript does for the runtime, which runs the indexer's loops in Rust
// and asks for what only JavaScript can do: run handlers, read and write
// storage, keep the in-memory store. Each request is answered, or reported to
// errorExit, which stops the runtime.

// The batch as handlers run it and storage writes it.
let toBatch = (state: HostState.t, batch: Runtime.batch): Batch.t => {
  let items = []
  batch.chains->Array.forEach(({chainId, items: built}) =>
    items->Array.pushMany(
      built->StoredItems.read(~context=(state->HostState.getChain(~chainId)).itemContext),
    )
  )
  let progressedChainsById = Dict.make()
  batch.progressedChains->Array.forEach(chain =>
    progressedChainsById->ChainId.Dict.set(chain.chainId, chain)
  )
  {totalBatchSize: batch.totalBatchSize, items, progressedChainsById}
}

let runBatch = async (state: HostState.t, ~handlerRuntime, ~batch: Runtime.batch) => {
  handlerRuntime->HandlerRuntime.refreshChains(~isRealtime=batch.isRealtime)
  let batch = state->toBatch(batch)
  state->HostState.setRunningHandlers(true)
  let result = await EventProcessing.processEventBatch(~batch, ~runtime=handlerRuntime)
  state->HostState.setRunningHandlers(false)
  switch result {
  | Error(errHandler) =>
    state->HostState.errorExit(errHandler)
    None
  | Ok() =>
    switch state->HostState.simulateDeadInputTracker {
    | Some(tracker) => tracker->SimulateDeadInputTracker.recordProcessed(~batch)
    | None => ()
    }
    Some(Runtime.Done())
  }
}

let runContractRegister = async (
  state: HostState.t,
  ~handlerRuntime,
  ~chainId,
  ~items: ChainBuffer.builtItems,
) => {
  let chain = state->HostState.getChain(~chainId)
  let items = items->StoredItems.read(~context=chain.itemContext)
  switch await ContractRegistration.runOrThrow(
    items,
    ~runtime=handlerRuntime,
    ~chainLogger=chain.logger,
  ) {
  | registrations => Some(Runtime.Registrations({registrations: registrations}))
  | exception exn =>
    state->HostState.errorExit(exn->ErrorHandling.make(~logger=chain.logger))
    None
  }
}

let commitRollback = async (
  state: HostState.t,
  ~bounds,
  ~diffBlocks,
  ~progressedChains: array<Runtime.progressedChain>,
  ~progressBeforeRollback,
) => {
  let diff = await state->InMemoryStore.prepareRollbackDiff(~bounds, ~diffBlocks)
  state
  ->HostState.logger
  ->Logger.trace(
    "Rollback entity changes",
    ~params={"deleted": diff["deletedEntities"], "upserted": diff["setEntities"]},
  )
  state->HostState.recordRollbackForHandlers(
    ~progressBeforeRollback,
    ~progressedChains,
    ~changedEntityIds=diff["changedEntityIds"],
  )
  Runtime.RollbackCommitted()
}

// What a test intercepting storage makes of a call. A call made after the
// stop is not made: the indexer hands its storage over.
let answerStorageCall = async (state: HostState.t, ~call: Runtime.storageCall) =>
  switch state->HostState.storageCallHook {
  | Some(hook) =>
    switch await hook(call) {
    | Some((fault, message)) => Runtime.StorageCallAnswered({fault, message})
    | None => Runtime.StorageCallAnswered({})
    }
  | None => Runtime.StorageCallAnswered({})
  }

// What a committed write freed. The rollback callbacks fire once its diff is
// durably written; one that throws stops the indexer like a failed write.
let commitWrite = async (state: HostState.t, ~writtenBlocks, ~rolledBackChains) => {
  state->Writing.commit(~writtenBlocks)
  if rolledBackChains->Utils.Array.notEmpty && RollbackCommit.callbacks->Utils.Array.notEmpty {
    switch await RollbackCommit.fire(~rolledBackChains) {
    | () => ()
    | exception exn =>
      state->HostState.errorExit(
        exn->ErrorHandling.make(~logger=state->HostState.logger, ~msg=Writing.writeFailedMsg),
      )
    }
  }
  Some(Runtime.Done())
}

// Starts the runtime, answering what it asks from then on.
let start = (state: HostState.t) => {
  let runtime = state->HostState.runtime
  let handlerRuntime = HandlerRuntime.make(state, ~isRealtime=runtime->Runtime.isRealtime)

  let failUnexpectedly = exn =>
    state->HostState.errorExit(
      exn->ErrorHandling.make(~logger=state->HostState.logger, ~msg=HostState.unexpectedErrorMsg),
    )

  // Answers once the work is done. None when the work stopped the indexer.
  let answerWith = (request, work: unit => promise<option<Runtime.answer>>) =>
    work()
    ->Promise.thenResolve(answer =>
      switch answer {
      | Some(answer) if !(state->HostState.isStopped) => runtime->Runtime.answer(request, answer)
      | _ => ()
      }
    )
    ->Promise.catch(exn => {
      failUnexpectedly(exn)
      Promise.resolve()
    })
    ->Promise.ignore

  // A throw here would otherwise land in the Rust turn that delivered the
  // request, with nothing to report it.
  state->HostState.bindDispatch((request: Runtime.request) =>
    try switch request {
    | RunBatch({request, batch}) =>
      answerWith(request, () => runBatch(state, ~handlerRuntime, ~batch))
    | RunContractRegister({request, chainId, items}) =>
      answerWith(request, () => runContractRegister(state, ~handlerRuntime, ~chainId, ~items))
    | RollbackCommit({request, bounds, diffBlocks, progressedChains, progressBeforeRollback}) =>
      answerWith(request, async () => Some(
        await commitRollback(
          state,
          ~bounds,
          ~diffBlocks,
          ~progressedChains,
          ~progressBeforeRollback,
        ),
      ))
    | StageWrite({
        request,
        batches,
        checkpoints,
        diffCheckpoints,
        writtenBlocks,
        upToBlocks,
        history,
        ?registeredAddresses,
      }) =>
      switch state->Writing.stage(
        ~batches,
        ~checkpoints,
        ~diffCheckpoints,
        ~writtenBlocks,
        ~upToBlocks,
        ~history,
        ~registeredAddresses,
      ) {
      | answer => runtime->Runtime.answer(request, answer)
      | exception exn =>
        state->HostState.errorExit(
          exn->ErrorHandling.make(~logger=state->HostState.logger, ~msg=Writing.writeFailedMsg),
        )
      }
    | WriteCommitted({request, writtenBlocks, rolledBackChains}) =>
      answerWith(request, () => commitWrite(state, ~writtenBlocks, ~rolledBackChains))
    | StorageCall({request, call}) =>
      answerWith(request, async () => Some(await answerStorageCall(state, ~call)))
    | ReportMetrics({request, runtime}) =>
      state
      ->HostState.runtime
      ->Runtime.answer(
        request,
        Metrics({
          counters: state->HostState.hostCounters,
          runtime: ?(runtime ? Some(NodeRuntime.sample()) : None),
        }),
      )
    | Exit(_) => ExitOnCaughtUp.run(state)
    | ArrivedAtHead(_) =>
      switch state->HostState.onArrivedAtHead {
      | Some(onArrivedAtHead) => onArrivedAtHead()
      | None => ()
      }
    | Failed({message, ?cause, ?context}) =>
      let error = JsError.make(cause->Option.getOr(message))->(Utils.magic: JsError.t => exn)
      state->HostState.errorExit(
        switch context {
        | Some(context) => Persistence.StorageError({message: context, reason: error})
        | None => error
        }->ErrorHandling.make(~logger=state->HostState.logger, ~msg=message),
      )
    } catch {
    | exn => failUnexpectedly(exn)
    }
  )

  state->HostState.startRuntime
}
