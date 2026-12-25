// What ReScript does for the runtime, which runs the indexer's loops in Rust
// and asks for what only JavaScript can do: run handlers, stage what
// they changed, send deliveries. Each request is answered, or reported to
// errorExit, which stops the runtime.

// The batch as handlers run it and its changes are staged, its events, and what reads
// for those that ran ahead.
let toBatch = (state: HostState.t, ~window, batch: Runtime.batch): (
  Batch.t,
  array<HandlerAttempt.event>,
  array<RowsLoader.t>,
) => {
  let items = []
  let events = []
  let loaders = []
  batch.chains->Array.forEach(ofChain =>
    switch ofChain {
    | InChunk({chainId, chunk}) =>
      let chunk = window->RunAhead.takeChunk(~chainId, ~number=chunk)
      items->Array.pushMany(chunk.items)
      events->Array.pushMany(chunk.events)
      loaders->Array.push(chunk.loader)->ignore
    | Built({chainId, items: built}) =>
      window->RunAhead.dropChunksOf(~chainId)
      let built =
        built->StoredItems.read(~context=(state->HostState.getChain(~chainId)).itemContext)
      items->Array.pushMany(built)
      events->Array.pushMany(window->RunAhead.eventsOf(built))
    }
  )
  let progressedChainsById = Dict.make()
  batch.progressedChains->Array.forEach(chain =>
    progressedChainsById->ChainId.Dict.set(chain.chainId, chain)
  )
  let batch = Batch.make(
    ~items,
    ~progressedChainsById,
    ~checkpointIds=batch.checkpointIds,
    ~checkpointChainIds=batch.checkpointChainIds,
    ~checkpointBlockNumbers=batch.checkpointBlockNumbers,
    ~checkpointEventsProcessed=batch.checkpointEventsProcessed,
    ~diffCheckpoints=batch.diffCheckpoints,
  )
  (batch, events, loaders)
}

let runBatch = async (state: HostState.t, ~window: RunAhead.t, ~batch: Runtime.batch) => {
  window.runtime->HandlerRuntime.refreshChains(~isRealtime=batch.isRealtime)
  state->HostState.startBatch(~historyChainIds=batch.historyChainIds)
  let (batch, events, loaders) = state->toBatch(~window, batch)
  state->HostState.setRunningHandlers(true)
  let result = await EventProcessing.processEventBatch(~batch, ~window, ~events, ~loaders)
  window->RunAhead.endBatch
  state->HostState.setRunningHandlers(false)
  switch result {
  | Error(errHandler) =>
    state->HostState.errorExit(errHandler)
    None
  | Ok(staged) => Some(Runtime.BatchDone({staged, front: window.rows.front}))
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
    let scope = chainId->Internal.chainScopeOf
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
  let window = RunAhead.make(handlerRuntime)

  let failUnexpectedly = exn =>
    state->HostState.errorExit(
      exn->ErrorHandling.make(~logger=state->HostState.logger, ~msg=HostState.unexpectedErrorMsg),
    )

  // Answers once the work is done. None when the work stopped the indexer.
  let answerWith = (
    request,
    ~then: Runtime.answered => unit=_ => (),
    work: unit => promise<option<Runtime.answer>>,
  ) =>
    work()
    ->Promise.thenResolve(answer =>
      switch answer {
      | Some(answer) if !(state->HostState.isStopped) =>
        then(runtime->Runtime.answer(request, answer))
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
      answerWith(
        request,
        ~then=({lastBatch, changedBytes}) =>
          window.rows->RowsAhead.afterBatch(~lastBatch, ~changedBytes),
        () => runBatch(state, ~window, ~batch),
      )
    | HandOverAhead({chunk, ?follows, chainId, items}) =>
      // Read whether or not they are still wanted, which frees them in Rust.
      let items =
        items->StoredItems.read(~context=(state->HostState.getChain(~chainId)).itemContext)
      if !(state->HostState.isStopped) {
        window->RunAhead.receiveChunk(~chainId, ~number=chunk, ~follows, items)
      }
    | RowsAnswer({read, rows, times, ?refusal}) =>
      switch state.awaitedRows->Map.get(read) {
      | Some({resolve, reject}) =>
        state.awaitedRows->Map.delete(read)->ignore
        switch refusal {
        | None => resolve((rows, times))
        | Some({message, reason}) =>
          reject(Persistence.StorageError({message, reason: Utils.Error.make(reason)}))
        }
      // The stop that dropped the read already settled it.
      | None => ()
      }
    | RowsBrought({reads, entity, ?chainId, ids, queries, ?brought}) =>
      window->RunAhead.tellWhyWaiting
      switch brought {
      | Some({count, time, ?newest}) if ids > 0 || newest !== None =>
        let entityConfig =
          (state->HostState.config).userEntities
          ->Array.find(entityConfig => entityConfig.index === entity)
          ->Option.getOrThrow
        let scope = chainId->Internal.chainScopeOf
        newest->Option.forEach(newest =>
          window.rows->RowsAhead.receive(
            window.rows->RowsAhead.tableOf(~entityConfig, ~scope),
            newest,
          )
        )
        if ids > 0 {
          state->HostState.recordStorageRead(
            ~storage=(state->HostState.storage).entityStoreName(entityConfig),
            ~operation=entityConfig->InMemoryStore.getByIdOperation(~scope),
            ~time,
            ~whereSize=ids,
            ~size=count,
            ~queries,
          )
        }
      | Some(_) | None => ()
      }
      reads->Array.forEach(read =>
        switch state.awaitedBringing->Map.get(read) {
        | Some(resolve) =>
          state.awaitedBringing->Map.delete(read)->ignore
          resolve(
            switch brought {
            | None => Refused
            | Some(_) => ids > 0 ? FromStorage : FromMemory
            },
          )
        // The stop that dropped the read already settled it.
        | None => ()
        }
      )
    | LookAhead({events}) => window->RunAhead.setEventsAhead(events)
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
      window->RunAhead.dropChunks
      answerWith(
        request,
        ~then=({lastBatch}) => window.rows->RowsAhead.afterRollback(~lastBatch),
        async () => Some(
          loadRollback(
            state,
            ~bounds,
            ~changed,
            ~progressedChains,
            ~committedProgress,
            ~progressBeforeRollback,
          ),
        ),
      )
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
      ->ignore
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
