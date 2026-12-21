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

// Runs the batch's handlers and answers with what they staged. While its runs
// miss rows, the batch answers with the rows it wants instead, and goes on
// once the `Rows` request carrying them comes: that request is the one it
// answers next.
let runBatch = async (state: HostState.t, ~handlerRuntime, ~request, ~batch: Runtime.batch) => {
  handlerRuntime->HandlerRuntime.refreshChains(~isRealtime=batch.isRealtime)
  let batch = state->toBatch(batch)
  let request = ref(request)
  let requestRows = reads =>
    Promise.make((resolve, reject) => {
      state.awaitingRows = Some({
        resume: (~request as rowsRequest, rows) => {
          request := rowsRequest
          resolve(rows)
        },
        abort: reject,
      })
      state->HostState.runtime->Runtime.answer(request.contents, RowsWanted({reads: reads}))
    })
  state->HostState.setRunningHandlers(true)
  let result = await EventProcessing.processEventBatch(
    ~batch,
    ~runtime=handlerRuntime,
    ~requestRows,
  )
  state->HostState.setRunningHandlers(false)
  switch result {
  | Error(errHandler) =>
    state->HostState.errorExit(errHandler)
    None
  | Ok(staged) => Some((request.contents, Runtime.BatchDone({staged: staged})))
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

let frontierOf = ({chainIds, checkpointIds}: Runtime.frontier) =>
  chainIds
  ->Array.mapWithIndex((chainId, index) => (chainId, checkpointIds->Array.getUnsafe(index)))
  ->Frontier.fromEntries

let loadRollback = (
  state: HostState.t,
  ~bounds: Runtime.frontier,
  ~changed: array<Runtime.rolledBackRows>,
  ~progressedChains,
  ~committedProgress,
  ~progressBeforeRollback,
) => {
  state->HostState.beginRollback(~bounds, ~committedProgress)
  let userEntities = (state->HostState.config).userEntities
  let changedEntityIds = changed->Array.flatMap(({entity, ?chainId, ids}) => {
    let entityConfig =
      userEntities
      ->Array.find(entityConfig => entityConfig.index === entity)
      ->Option.getOrThrow
    let scope = switch chainId {
    | Some(chainId) => Internal.Chain(chainId)
    | None => CrossChain
    }
    state
    ->HostState.runtime
    ->Storage.rolledBackIds(~table=entityConfig.table, ids)
    ->Array.map((entityId): HostState.changedEntityId => {
      entityName: entityConfig.name,
      entityId,
      scope,
    })
  })
  state
  ->HostState.logger
  ->Logger.trace("Rollback entity changes", ~params={"changed": changedEntityIds->Array.length})
  state->HostState.recordRollbackForHandlers(
    ~progressBeforeRollback,
    ~progressedChains,
    ~changedEntityIds,
  )
  state->DeliveryLoop.rollbackArmed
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
      isRollbackDiffWritten: rollbackBounds->Option.isSome,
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
let exitOnceDelivered = async (state: HostState.t) => {
  if !(state->HostState.isStopped || state->HostState.deliveries->DeliveryLoop.isDrained) {
    state
    ->HostState.logger
    ->Logger.info(
      "Indexing reached the end block. Waiting for deliveries to be sent or given up before exiting.",
    )
  }
  await state->DeliveryLoop.whenDrained
  if !(state->HostState.isStopped) {
    (state->HostState.onExit)()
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

  // A throw here would otherwise land in the Rust turn that delivered the
  // request, with nothing to report it.
  state->HostState.bindDispatch((request: Runtime.request) =>
    try switch request {
    | RunBatch({request, batch}) =>
      runBatch(state, ~handlerRuntime, ~request, ~batch)
      ->Promise.thenResolve(answer =>
        switch answer {
        | Some((request, answer)) if !(state->HostState.isStopped) =>
          runtime->Runtime.answer(request, answer)
        | _ => ()
        }
      )
      ->Promise.catch(exn => {
        if !(state->HostState.isStopped) {
          failUnexpectedly(exn)
        }
        Promise.resolve()
      })
      ->Promise.ignore
    | Rows({request, rows}) =>
      switch state.awaitingRows {
      | Some({resume}) =>
        state.awaitingRows = None
        resume(~request, rows)
      | None => failUnexpectedly(Utils.Error.make("Rows came for no batch waiting on them"))
      }
    | RunContractRegister({request, chainId, items}) =>
      answerWith(request, () => runContractRegister(state, ~handlerRuntime, ~chainId, ~items))
    | RollbackStarted({reorgChainId}) => state->DeliveryLoop.pause(~reorgChainId)
    | LoadRollback({
        request,
        bounds,
        changed,
        progressedChains,
        committedProgress,
        progressBeforeRollback,
      }) =>
      answerWith(request, async () => Some(
        loadRollback(
          state,
          ~bounds,
          ~changed,
          ~progressedChains,
          ~committedProgress,
          ~progressBeforeRollback,
        ),
      ))
    | Committed({frontier, writtenBlocks, ?rollbackBounds}) =>
      state->onCommitted(~frontier, ~writtenBlocks, ~rollbackBounds)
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
    // Everything is processed and written.
    | Exit(_) =>
      state
      ->exitOnceDelivered
      ->Promise.catch(exn => {
        failUnexpectedly(exn)
        Promise.resolve()
      })
      ->Promise.ignore
    | ArrivedAtHead(_) =>
      switch state->HostState.onArrivedAtHead {
      | Some(onArrivedAtHead) => onArrivedAtHead()
      | None => ()
      }
    | Failed({message, ?cause, ?refusedWhile}) =>
      let error = JsError.make(cause->Option.getOr(message))->(Utils.magic: JsError.t => exn)
      state->HostState.errorExit(
        switch refusedWhile {
        | Some(context) =>
          Persistence.StorageError({message: context, reason: error->JsExn.anyToExnInternal})
        | None => error
        }->ErrorHandling.make(~logger=state->HostState.logger, ~msg=message),
      )
    } catch {
    | exn => failUnexpectedly(exn)
    }
  )

  state->DeliveryLoop.start
  state->HostState.startRuntime
}
