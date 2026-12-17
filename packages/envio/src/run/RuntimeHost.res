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
  let shouldSaveHistory = Dict.make()
  batch.history->Array.forEach(({chainId, shouldSaveHistory: saves}) =>
    shouldSaveHistory->ChainId.Dict.set(chainId, saves)
  )
  {
    totalBatchSize: batch.totalBatchSize,
    items,
    progressedChainsById,
    history: state->HostState.config->HistoryPolicy.decide(~shouldSaveHistory),
    checkpointChainIds: batch.checkpointChainIds,
    checkpointBlockNumbers: batch.checkpointBlockNumbers,
    checkpointBlockHashes: batch.checkpointBlockHashes,
    checkpointEventsProcessed: batch.checkpointEventsProcessed,
    registeredAddresses: batch.registeredAddresses->Option.mapOr([], registered => [registered]),
  }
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
  | Ok() => Some(Runtime.Done())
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

// Flushes first: the target checkpoint, the progress diff and the rollback
// diff must all be computed from the same db state. Otherwise an in-flight
// batch lands after the progress reads and its entity changes get reverted
// without the chain progress being rolled back, so the events are never
// reprocessed.
let prepareRollback = async (state: HostState.t, ~reorgChainId, ~targetBlockNumber) => {
  // Nothing more of the chains it may take back is sent until the rollback's
  // write says which deliveries it removed.
  state->DeliveryLoop.pause(~reorgChainId)
  await state->Writing.flush
  let storage = state->HostState.storage
  let floorCheckpointId = switch await storage.getRollbackTargetCheckpoint(
    ~reorgChainId,
    ~lastKnownValidBlockNumber=targetBlockNumber,
  ) {
  | Some(checkpointId) => checkpointId
  // Storage keeps no checkpoint a rollback can revert: every committed batch
  // stays.
  | None =>
    let committed = state->HostState.committedFrontier
    switch (state->HostState.config).checkpointSequence {
    | PerChain => committed->Frontier.get(reorgChainId)
    | SharedAcrossChains => committed->Frontier.max
    }
  }
  // The diff computed here replaces a pending one rather than merging with it,
  // so its deletes have to cover everything that one would have deleted. The
  // flush above leaves a diff pending only when no batch has come along to
  // carry it.
  let floors = {
    let config = state->HostState.config
    let next = RollbackFloors.make(
      ~sequence=config.checkpointSequence,
      ~chainIds=config.chainMap->ChainMap.keys,
      ~reorgChainId,
      ~floorCheckpointId,
      ~forkBlockNumber=targetBlockNumber,
    )
    switch state->HostState.pendingRollback {
    | None => next
    | Some({floors: pending}) => RollbackFloors.merge(pending, next)
    }
  }
  let progressDiffs = (await storage.getRollbackProgressDiff(~floors))->Array.map((
    diff
  ): Runtime.progressDiff => {
    chainId: diff["chain_id"],
    blockNumber: diff["new_progress_block_number"],
    eventsProcessed: Float.fromString(diff["events_processed_diff"])->Option.getOrThrow,
  })
  let forkBlocks =
    state
    ->HostState.chainIds
    ->Array.filterMap(chainId =>
      floors
      ->RollbackFloors.forkBlockNumber(chainId)
      ->Option.map((blockNumber): Runtime.chainBlock => {chainId, blockNumber})
    )
  (floors, Runtime.RollbackPrepared({progressDiffs, forkBlocks}))
}

let commitRollback = async (
  state: HostState.t,
  ~floors,
  ~progressedChains: array<Runtime.progressedChain>,
  ~rolledBackAddresses: array<Runtime.rolledBackAddressKey>,
  ~committedProgress,
  ~progressBeforeRollback,
) => {
  let diff = await state->InMemoryStore.prepareRollbackDiff(
    ~floors,
    ~progressedChains=progressedChains->Array.map((chain): InternalTable.Chains.progressedChain => {
      chainId: chain.chainId,
      progressBlockNumber: chain.progressBlockNumber,
      progressBlockTime: chain.progressBlockTime,
      sourceBlockNumber: chain.sourceBlockNumber,
      totalEventsProcessed: chain.totalEventsProcessed,
    }),
    ~rolledBackAddresses=rolledBackAddresses->Array.map((key): AddressRows.key => {
      chainId: key.chainId,
      address: key.address,
      contractId: key.contractId,
    }),
    ~committedProgress,
  )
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
  state->DeliveryLoop.rollbackArmed
  Runtime.RollbackCommitted()
}

let stageChainMeta = (state: HostState.t, chains: array<Runtime.chainMeta>) => {
  let chainsData: dict<InternalTable.Chains.metaFields> = Dict.make()
  chains->Array.forEach(chain =>
    chainsData->ChainId.Dict.set(
      chain.chainId,
      {
        firstEventBlockNumber: chain.firstEventBlockNumber->Null.fromOption,
        latestFetchedBlockNumber: chain.latestFetchedBlockNumber,
        timestampCaughtUpToHeadOrEndblock: chain.readyAt
        ->Option.map(Date.fromTime)
        ->Null.fromOption,
        isHyperSync: chain.isHyperSync,
      },
    )
  )
  state->Writing.setChainMeta(chainsData)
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
  // Between a rollback's prepare and its commit, which the runtime asks for in
  // turn.
  let rollbackFloors = ref(None)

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
    | RollbackPrepare({request, reorgChainId, targetBlockNumber}) =>
      answerWith(request, async () => {
        let (floors, answer) = await prepareRollback(state, ~reorgChainId, ~targetBlockNumber)
        rollbackFloors := Some(floors)
        Some(answer)
      })
    | RollbackCommit({
        request,
        progressedChains,
        rolledBackAddresses,
        committedProgress,
        progressBeforeRollback,
      }) =>
      answerWith(request, async () => {
        let answer = await commitRollback(
          state,
          ~floors=rollbackFloors.contents->Option.getOrThrow,
          ~progressedChains,
          ~rolledBackAddresses,
          ~committedProgress,
          ~progressBeforeRollback,
        )
        rollbackFloors := None
        Some(answer)
      })
    | FinalizeBackfill({request, chainIds}) =>
      answerWith(request, async () => {
        let readyAt = await FinalizeBackfill.run(state, ~chainIds)
        readyAt->Option.map(readyAt => Runtime.Finalized({readyAt: readyAt->Date.getTime}))
      })
    | Flush({request}) =>
      answerWith(request, async () => {
        await state->Writing.flush
        Some(Runtime.Done())
      })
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
    | StageChainMeta({chains}) => state->stageChainMeta(chains)
    | ArrivedAtHead(_) =>
      switch state->HostState.onArrivedAtHead {
      | Some(onArrivedAtHead) => onArrivedAtHead()
      | None => ()
      }
    | Failed({message, ?cause}) =>
      state->HostState.errorExit(
        JsError.make(cause->Option.getOr(message))
        ->(Utils.magic: JsError.t => exn)
        ->ErrorHandling.make(~logger=state->HostState.logger, ~msg=message),
      )
    } catch {
    | exn => failUnexpectedly(exn)
    }
  )

  state->DeliveryLoop.start
  state->HostState.startRuntime

  // Resuming already ready means the FinalizingIndexes phase is behind us and
  // won't run again, so this is the only pass that can restore an index the
  // database lost while the indexer was down.
  if isRealtime {
    state->FinalizeBackfill.repairSchemaIndexes->Promise.ignore
  }
}
