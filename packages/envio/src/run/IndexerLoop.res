// What ReScript does for the runtime, which runs the indexer's loops in Rust
// and asks for what only JavaScript can do: run handlers, read and write
// storage, keep the in-memory store. Each request is answered, or reported to
// errorExit, which stops the runtime.

// The batch as handlers run it and storage writes it.
let toBatch = (state: IndexerState.t, batch: Runtime.batch): Batch.t => {
  let items = []
  batch.chains->Array.forEach(({chainId, items: built}) =>
    items->Array.pushMany(
      built->StoredItems.read(~context=(state->IndexerState.getChainState(~chainId)).itemContext),
    )
  )
  let progressedChainsById = Dict.make()
  batch.progressedChains->Array.forEach(chain =>
    progressedChainsById->ChainId.Dict.set(
      chain.chainId,
      (
        {
          chainId: chain.chainId,
          batchSize: chain.batchSize,
          progressBlockNumber: chain.progressBlockNumber,
          progressBlockTime: chain.progressBlockTime,
          sourceBlockNumber: chain.sourceBlockNumber,
          totalEventsProcessed: chain.totalEventsProcessed,
          isProgressAtHeadWhenBatchCreated: chain.isProgressAtHeadWhenBatchCreated,
        }: Batch.chainAfterBatch
      ),
    )
  )
  let shouldSaveHistory = Dict.make()
  batch.history->Array.forEach(({chainId, shouldSaveHistory: saves}) =>
    shouldSaveHistory->ChainId.Dict.set(chainId, saves)
  )
  {
    totalBatchSize: batch.totalBatchSize,
    items,
    progressedChainsById,
    history: state->IndexerState.config->HistoryPolicy.decide(~shouldSaveHistory),
    checkpointIds: batch.checkpointIds,
    checkpointChainIds: batch.checkpointChainIds,
    checkpointBlockNumbers: batch.checkpointBlockNumbers,
    checkpointBlockHashes: batch.checkpointBlockHashes,
    checkpointItemsCount: batch.checkpointItemsCount,
    checkpointEventsProcessed: batch.checkpointEventsProcessed,
    registeredAddresses: batch.registeredAddresses->Array.map((address): AddressRows.staged => {
      row: {
        chainId: address.chainId,
        address: address.address,
        contractId: address.contractId,
        registrationBlock: address.registrationBlock,
      },
      checkpointId: address.checkpointId,
    }),
  }
}

let runBatch = async (state: IndexerState.t, ~handlerRuntime, ~batch: Runtime.batch) => {
  handlerRuntime->HandlerRuntime.refreshChains(~isRealtime=batch.isRealtime)
  let batch = state->toBatch(batch)
  state->IndexerState.setRunningHandlers(true)
  let result = await EventProcessing.processEventBatch(~batch, ~runtime=handlerRuntime)
  state->IndexerState.setRunningHandlers(false)
  switch result {
  | Error(errHandler) =>
    state->IndexerState.errorExit(errHandler)
    None
  | Ok() =>
    switch state->IndexerState.simulateDeadInputTracker {
    | Some(tracker) => tracker->SimulateDeadInputTracker.recordProcessed(~batch)
    | None => ()
    }
    Some(Runtime.Done())
  }
}

let runContractRegister = async (
  state: IndexerState.t,
  ~handlerRuntime,
  ~chainId,
  ~items: ChainBuffer.builtItems,
) => {
  let chainState = state->IndexerState.getChainState(~chainId)
  let items = items->StoredItems.read(~context=chainState.itemContext)
  switch await ContractRegistration.runOrThrow(
    items,
    ~runtime=handlerRuntime,
    ~chainLogger=chainState.logger,
  ) {
  | registrations => Some(Runtime.Registrations({registrations: registrations}))
  | exception exn =>
    state->IndexerState.errorExit(exn->ErrorHandling.make(~logger=chainState.logger))
    None
  }
}

// Flushes first: the target checkpoint, the progress diff and the rollback
// diff must all be computed from the same db state. Otherwise an in-flight
// batch lands after the progress reads and its entity changes get reverted
// without the chain progress being rolled back, so the events are never
// reprocessed.
let prepareRollback = async (state: IndexerState.t, ~reorgChainId, ~targetBlockNumber) => {
  await state->Writing.flush
  let storage = state->IndexerState.storage
  let floorCheckpointId = switch await storage.getRollbackTargetCheckpoint(
    ~reorgChainId,
    ~lastKnownValidBlockNumber=targetBlockNumber,
  ) {
  | Some(checkpointId) => checkpointId
  | None => 0n
  }
  // The diff computed here replaces a pending one rather than merging with it,
  // so its deletes have to cover everything that one would have deleted. The
  // flush above leaves a diff pending only when no batch has come along to
  // carry it.
  let floors = {
    let config = state->IndexerState.config
    let next = RollbackFloors.make(
      ~sequence=config.checkpointSequence,
      ~chainIds=config.chainMap->ChainMap.keys,
      ~reorgChainId,
      ~floorCheckpointId,
      ~forkBlockNumber=targetBlockNumber,
    )
    switch state->IndexerState.pendingRollback {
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
    ->IndexerState.chainIds
    ->Array.filterMap(chainId =>
      floors
      ->RollbackFloors.forkBlockNumber(chainId)
      ->Option.map((blockNumber): Runtime.chainBlock => {chainId, blockNumber})
    )
  (floors, Runtime.RollbackPrepared({progressDiffs, forkBlocks}))
}

let commitRollback = async (
  state: IndexerState.t,
  ~floors,
  ~progressedChains: array<Runtime.progressedChain>,
  ~rolledBackAddresses: array<Runtime.rolledBackAddressKey>,
  ~committedProgress,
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
  ->IndexerState.logger
  ->Logger.trace(
    "Rollback entity changes",
    ~params={"deleted": diff["deletedEntities"], "upserted": diff["setEntities"]},
  )
  Runtime.RollbackCommitted({
    diffFrontier: diff["diffFrontier"]
    ->Frontier.entries
    ->Array.map(((chainId, checkpointId)): Runtime.chainCheckpoint => {chainId, checkpointId}),
  })
}

let stageChainMeta = (state: IndexerState.t, chains: array<Runtime.chainMeta>) => {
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

// Starts the runtime, answering what it asks from then on.
let start = (state: IndexerState.t) => {
  let runtime = state->IndexerState.runtime
  let handlerRuntime = HandlerRuntime.make(state, ~isRealtime=runtime->Runtime.isRealtime)
  // Between a rollback's prepare and its commit, which the runtime asks for in
  // turn.
  let rollbackFloors = ref(None)

  // Answers once the work is done. None when the work stopped the indexer.
  let answerWith = (request, work: unit => promise<option<Runtime.answer>>) =>
    work()
    ->Promise.thenResolve(answer =>
      switch answer {
      | Some(answer) if !(state->IndexerState.isStopped) => runtime->Runtime.answer(request, answer)
      | _ => ()
      }
    )
    ->Promise.catch(exn => {
      state->IndexerState.errorExit(
        exn->ErrorHandling.make(
          ~logger=state->IndexerState.logger,
          ~msg=IndexerState.unexpectedErrorMsg,
        ),
      )
      Promise.resolve()
    })
    ->Promise.ignore

  state->IndexerState.bindDispatch((request: Runtime.request) => {
    let requestId = request.request->Option.getUnsafe
    switch request.kind {
    | "RunBatch" =>
      answerWith(requestId, () =>
        runBatch(state, ~handlerRuntime, ~batch=request.batch->Option.getUnsafe)
      )
    | "RunContractRegister" =>
      answerWith(requestId, () =>
        runContractRegister(
          state,
          ~handlerRuntime,
          ~chainId=request.chainId->Option.getUnsafe,
          ~items=request.items->Option.getUnsafe,
        )
      )
    | "RollbackPrepare" =>
      answerWith(requestId, async () => {
        let (floors, answer) = await prepareRollback(
          state,
          ~reorgChainId=request.reorgChainId->Option.getUnsafe,
          ~targetBlockNumber=request.targetBlockNumber->Option.getUnsafe,
        )
        rollbackFloors := Some(floors)
        Some(answer)
      })
    | "RollbackCommit" =>
      answerWith(requestId, async () => {
        let answer = await commitRollback(
          state,
          ~floors=rollbackFloors.contents->Option.getOrThrow,
          ~progressedChains=request.progressedChains->Option.getUnsafe,
          ~rolledBackAddresses=request.rolledBackAddresses->Option.getUnsafe,
          ~committedProgress=request.committedProgress->Option.getUnsafe,
        )
        rollbackFloors := None
        Some(answer)
      })
    | "FinalizeBackfill" =>
      answerWith(requestId, async () => {
        let readyAt = await FinalizeBackfill.run(
          state,
          ~chainIds=request.chainIds->Option.getUnsafe,
        )
        Some(Runtime.Finalized({readyAt: ?(readyAt->Option.map(Date.getTime))}))
      })
    | "Exit" =>
      answerWith(requestId, async () => {
        await ExitOnCaughtUp.run(state)
        Some(Runtime.Done())
      })
    | "StageChainMeta" => state->stageChainMeta(request.chains->Option.getUnsafe)
    | "ArrivedAtHead" =>
      switch state->IndexerState.onArrivedAtHead {
      | Some(onArrivedAtHead) => onArrivedAtHead()
      | None => ()
      }
    | "Failed" =>
      let message = request.message->Option.getUnsafe
      state->IndexerState.errorExit(
        JsError.make(request.cause->Option.getOr(message))
        ->(Utils.magic: JsError.t => exn)
        ->ErrorHandling.make(~logger=state->IndexerState.logger, ~msg=message),
      )
    | kind => JsError.throwWithMessage(`Internal error: unknown runtime request "${kind}"`)
    }
  })

  // Resuming already ready means the FinalizingIndexes phase is behind us and
  // won't run again, so this is the only pass that can restore an index the
  // database lost while the indexer was down.
  if runtime->Runtime.isRealtime {
    state->FinalizeBackfill.repairSchemaIndexes->Promise.ignore
  }

  runtime->Runtime.start
}
