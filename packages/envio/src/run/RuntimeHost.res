// What ReScript does for the runtime, which runs the indexer's loops in Rust
// and asks for what only JavaScript can do: run handlers, read and write
// storage, keep the in-memory store. Each request is answered, or reported to
// errorExit, which stops the runtime.

// The batch as handlers run it and its changes are staged.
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
  Batch.make(
    ~items,
    ~progressedChainsById,
    ~checkpointIds=batch.checkpointIds,
    ~checkpointChainIds=batch.checkpointChainIds,
    ~checkpointBlockNumbers=batch.checkpointBlockNumbers,
    ~checkpointEventsProcessed=batch.checkpointEventsProcessed,
    ~diffCheckpoints=batch.diffCheckpoints,
  )
}

let runBatch = async (state: HostState.t, ~handlerRuntime, ~batch: Runtime.batch) => {
  handlerRuntime->HandlerRuntime.refreshChains(~isRealtime=batch.isRealtime)
  let batch = state->toBatch(batch)
  state->HostState.setRunningHandlers(true)
  let result = await EventProcessing.processEventBatch(~batch, ~runtime=handlerRuntime)
  state->HostState.setRunningHandlers(false)
  switch result {
  | Error(HandlerThrew({error, chainId, blockNumber})) =>
    state->HostState.handlerThrew(error, ~answer=HandlerThrew({chainId, blockNumber}))
  | Error(RollbackHandlerThrew({error, chainId})) =>
    state->HostState.handlerThrew(error, ~answer=RollbackHandlerThrew({chainId: chainId}))
  | Error(Unrecoverable(error)) =>
    state->HostState.errorExit(error)
    None
  | Ok(None) => None
  | Ok(Some(staged)) => Some(Runtime.BatchDone({staged, heapUse: NodeRuntime.heapUse()}))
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
  switch await ContractRegistration.run(items, ~runtime=handlerRuntime, ~chainLogger=chain.logger) {
  | Ok(registrations) => Some(Runtime.Registrations({registrations: registrations}))
  | Error({error, item}) =>
    state->HostState.handlerThrew(error, ~answer=HostState.handlerThrewOn(item))
  }
}

let frontierOf = ({chainIds, checkpointIds}: Runtime.frontier) =>
  chainIds
  ->Array.mapWithIndex((chainId, index) => (chainId, checkpointIds->Array.getUnsafe(index)))
  ->Frontier.fromEntries

let loadRollback = async (
  state: HostState.t,
  ~bounds: Runtime.frontier,
  ~progressedChains,
  ~committedProgress,
  ~progressBeforeRollback,
) => {
  let diff = await state->InMemoryStore.loadRollback(~bounds, ~committedProgress)
  state
  ->HostState.logger
  ->Logger.trace(
    "Rollback entity changes",
    ~params={"deleted": diff["deletedEntities"], "upserted": diff["setEntities"]},
  )
  state->HostState.recordRollbackForHandlers(
    ~rolledBackChainIds=bounds.chainIds,
    ~progressBeforeRollback,
    ~progressedChains,
    ~changedEntityIds=diff["changedEntityIds"],
  )
  state->DeliveryLoop.rollbackLoaded(~chainIds=bounds.chainIds)
  Runtime.Done()
}

let onCommitted = (
  state: HostState.t,
  ~frontier: Runtime.frontier,
  ~writtenBlocks: array<Runtime.chainBlock>,
  ~rollbackBounds: option<Runtime.frontier>,
) => {
  let frontier = frontier->frontierOf
  state->HostState.markCommitted(
    ~frontier,
    ~writtenBlocks={
      ...writtenBlocks
      ->Array.map(({chainId, blockNumber}) => (chainId, blockNumber))
      ->WrittenBlocks.fromEntries,
      rollbackDiffWrittenFor: switch rollbackBounds {
      | Some({chainIds}) => chainIds
      | None => []
      },
    },
  )
  state->DeliveryLoop.onWriteCommitted(
    ~saved=state->HostState.takeCommittedDeliveries,
    ~rollbackBounds=rollbackBounds->Option.map(frontierOf),
  )
  switch state->HostState.onCommitted {
  | Some(onCommitted) => onCommitted(state->HostState.committedFrontier)
  | None => ()
  }
}

// Deliveries are still being sent when the run is over, and every one is sent
// or given up before the exit: a pending one would otherwise wait for a run
// that may never come.
let finishDeliveries = async (state: HostState.t) => {
  if !(state->HostState.isStopped || state->HostState.deliveries->DeliveryLoop.isDrained) {
    state
    ->HostState.logger
    ->Logger.info(
      "Indexing reached the end block. Waiting for deliveries to be sent or given up before exiting.",
    )
  }
  await state->DeliveryLoop.whenDrained
}

// The failure the run stopped on.
let failureOf = (~message, ~cause, ~refusedWhile, ~logger) => {
  let error = JsError.make(cause->Option.getOr(message))->(Utils.magic: JsError.t => exn)
  switch refusedWhile {
  | Some(context) =>
    Persistence.StorageError({message: context, reason: error->JsExn.anyToExnInternal})
  | None => error
  }->ErrorHandling.make(~logger, ~msg=message)
}

// Rust hands a batch over while the one before it still runs, so the next one
// starts without waiting for Rust. They run one at a time, with a turn of the
// event loop in between for the timers and I/O of user code.
let makeBatchQueue = () => {
  let previous = ref(Promise.resolve())
  (run: unit => promise<option<Runtime.answer>>) => {
    let ran = previous.contents->Promise.then(run)
    previous :=
      ran
      ->Promise.catch(_ => Promise.resolve(None))
      ->Promise.then(_ => Promise.make((resolve, _) => NodeJs.setImmediate(() => resolve())))
    ran
  }
}

// Starts the runtime, answering what it asks from then on.
let start = (state: HostState.t) => {
  let runtime = state->HostState.runtime
  let isRealtime = runtime->Runtime.isRealtime
  let handlerRuntime = HandlerRuntime.make(state, ~isRealtime)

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

  let inBatchOrder = makeBatchQueue()

  // A throw here would otherwise land in the Rust turn that delivered the
  // request, with nothing to report it.
  state->HostState.bindDispatch((request: Runtime.request) =>
    try switch request {
    | RunBatch({request, batch}) =>
      answerWith(request, () =>
        inBatchOrder(
          async () =>
            state->HostState.isStopped || state->HostState.hasHandlerThrown
              ? None
              : await runBatch(state, ~handlerRuntime, ~batch),
        )
      )
    | RunContractRegister({request, chainId, items}) =>
      answerWith(request, () => runContractRegister(state, ~handlerRuntime, ~chainId, ~items))
    | RollbackStarted({reorgChainId}) => state->DeliveryLoop.pause(~reorgChainId)
    | LoadRollback({
        request,
        bounds,
        progressedChains,
        committedProgress,
        progressBeforeRollback,
      }) =>
      answerWith(request, async () => Some(
        await loadRollback(
          state,
          ~bounds,
          ~progressedChains,
          ~committedProgress,
          ~progressBeforeRollback,
        ),
      ))
    | Committed({frontier, writtenBlocks, ?rollbackBounds}) =>
      state->onCommitted(~frontier, ~writtenBlocks, ~rollbackBounds)
    | ForgetChain({chainId}) => state->HostState.forgetChain(~chainId)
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
    | FinishBeforeExit({request}) =>
      answerWith(request, async () => {
        await state->finishDeliveries
        state->HostState.logger->Logger.flush
        Some(Runtime.Done())
      })
    | Exit(_) =>
      if !(state->HostState.isStopped) {
        (state->HostState.onExit)()
      }
    // Only a main thread that runs no handlers itself starts others.
    | StartHandlerThread(_) =>
      runtime->Indexer.refuseHandlerThread(
        ~reason="only the main thread starts others.",
        ~logger=(state->HostState.logger).output.native,
      )
    | Failed({message, ?cause, ?refusedWhile}) =>
      state->HostState.errorExit(
        failureOf(~message, ~cause, ~refusedWhile, ~logger=state->HostState.logger),
      )
    } catch {
    | exn => failUnexpectedly(exn)
    }
  )

  state->DeliveryLoop.start
  state->HostState.startRuntime
}
