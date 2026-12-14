// Sends the saved deliveries: the calls of effects with mode
// "durableDeliveryAfterCommit". Each runs its effect's function once the write
// that saved it committed, at least once, retried with the effect's backoff
// until an attempt succeeds or `retry.giveUpAfter` passes. Every outcome is
// written back, so a restart picks up what is still pending.
//
// One lane per effect and chain, filled from storage a window at a time, so a
// backlog of any size is sent without holding it in memory. Deliveries are
// sent in parallel within the rate limit, in no order, except around a
// rollback: a delivery called from onRollback waits for the attempts of the
// removed blocks still on the way, and the deliveries of later blocks of its
// chain wait for it.

open Delivery

// The most rows one lane reads from storage at a time.
let windowSize = 5000

let chainIds = (state: HostState.t) =>
  state.chains->Dict.valuesToArray->Array.map(chain => chain.itemContext.chainId)

let deliveryEffects = (state: HostState.t) =>
  state
  ->HostState.effects
  ->Array.filter(effect =>
    switch effect.mode {
    | DurableDeliveryAfterCommit(_) => true
    | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput => false
    }
  )

let isDrained = (loop: Delivery.t) =>
  loop.queued->Utils.Array.isEmpty &&
  loop.lanes
  ->Map.values
  ->Iterator.toArray
  ->Array.every(lane => lane.rows->Set.size === 0 && !lane.hasMore && !lane.isReading) &&
  loop.boundaries->Map.values->Iterator.toArray->Array.every(Utils.Array.isEmpty) &&
  !loop.isRecording &&
  loop.outcomes.succeeded->Utils.Array.isEmpty &&
  loop.outcomes.failed->Utils.Array.isEmpty &&
  loop.outcomes.givenUp->Utils.Array.isEmpty

let wakeDrainWaiters = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  if loop.isPaused || state->HostState.isStopped || loop->isDrained {
    let waiters = loop.drainWaiters
    loop.drainWaiters = []
    waiters->Array.forEach(resolve => resolve())
  }
}

let removeRow = (state: HostState.t, row: row) => {
  let loop = state->HostState.deliveries
  let chainId = row.lane.chainId
  if row.isRollbackBoundary {
    switch loop.boundaries->Map.get(chainId) {
    | Some(rows) => loop.boundaries->Map.set(chainId, rows->Array.filter(other => other !== row))
    | None => ()
    }
  } else {
    row.lane.rows->Set.delete(row)->ignore
  }
}

let outcomeOf = (
  {row, firstAttemptedAt, error}: Delivery.outcome,
): StorageClient.deliveryOutcome => {
  chainId: row.lane.chainId,
  checkpointId: row.checkpointId,
  index: row.index,
  attemptCount: row.attemptCount,
  firstAttemptedAt,
  ?error,
}

// One `recordDeliveryOutcomes` at a time, taking every outcome that came in
// while the last one was on its way.
let rec recordOutcomes = async (state: HostState.t) => {
  let loop = state->HostState.deliveries
  let {succeeded, failed, givenUp} = loop.outcomes
  if (
    !loop.isRecording &&
    (succeeded->Utils.Array.notEmpty ||
    failed->Utils.Array.notEmpty ||
    givenUp->Utils.Array.notEmpty)
  ) {
    loop.isRecording = true
    loop.outcomes = Delivery.emptyOutcomes()
    let at = (state->HostState.clock).wallTime()
    let storage = state->HostState.storage
    let _ = await state->ConnectionRetry.retryUntilReachable(~operation="delivery outcomes", () =>
      storage.recordDeliveryOutcomes(
        ~succeeded=succeeded->Array.map(outcomeOf),
        ~failed=failed->Array.map(outcomeOf),
        ~givenUp=givenUp->Array.map(outcomeOf),
        ~at,
      )
    )
    loop.isRecording = false
    await recordOutcomes(state)
  }
  state->wakeDrainWaiters
}

let errorText = exn =>
  switch exn->Utils.prettifyExn->Utils.exnMessage {
  | Some(message) => message
  | None => String.make(exn)
  }

let retryWarning = (~effectName, ~isRollbackBoundary) =>
  `Effect "${effectName}" failed and is being retried. Indexing continues, and the delivery stays saved until it is sent.${isRollbackBoundary
      ? " It was called from onRollback, so later deliveries on this chain wait for it."
      : ""}`

let givenUpTail = `It is not sent again. Its input and last error stay in the table "envio_deliveries" with status "given_up".`

let fail = (state: HostState.t, message) =>
  state->HostState.errorExit(
    Utils.Error.make(message)->ErrorHandling.make(~logger=state->HostState.logger, ~msg=message),
  )

// To use a new input, a new effect takes over: the saved deliveries can only
// be read with the schema they were saved with. Only a row saved by an
// earlier run can fail, this run saves what its own schema serialized.
let failOnInputMismatch = (state: HostState.t, ~effect: Internal.effect, error: S.error) =>
  state->fail(
    `A saved delivery of the effect "${effect.name}" doesn't match its "input" schema, so it can't be sent: ${error->S.Error.message}. Change "input" back so "${effect.name}" sends what is saved. To use a new input, create a new effect under another name, and remove "${effect.name}" only once it has no saved deliveries left.`,
  )

let rowLogger = (state: HostState.t, row: row) =>
  (state->HostState.getChain(~chainId=row.lane.chainId)).logger->Logger.withFields({
    "effect": row.lane.effect.name,
  })

// The context a delivery's function gets: there is no handler to read from or
// write to, only the chain it was called on.
let contextOf = (logger, ~chainId) =>
  {
    "log": logger->Logger.asContextLog,
    "chain": {"id": chainId},
  }->(Utils.magic: {..} => Internal.effectContext)

let isSending = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.state === Running && !loop.isPaused && !(state->HostState.isStopped)
}

// The lowest pending onRollback delivery of a chain holds back what comes
// after it.
let gateOf = (loop: Delivery.t, ~chainId) =>
  loop.boundaries
  ->Map.get(chainId)
  ->Option.flatMap(rows => rows->Array.get(0))
  ->Option.map(first => first.checkpointId)

let canStart = (row: row, ~gate) =>
  !row.isAttempting &&
  !row.isCancelled &&
  !row.isBackingOff &&
  gate->Option.mapOr(true, gate => row.checkpointId < gate)

let rec readIfLow = (state: HostState.t, lane: lane) =>
  if lane.hasMore && !lane.isReading && lane.rows->Set.size < windowSize / 2 {
    state->read(lane)->ignore
  }

// Starts everything that may start. Runs whenever a gate can lift: on start,
// after a commit or a rollback, and when an onRollback delivery or an attempt
// of a removed block ends.
and pump = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  if state->isSending {
    let lanes = loop.lanes->Map.values->Iterator.toArray
    lanes->Array.forEach(lane => state->readIfLow(lane))
    loop.boundaries->Map.forEachWithKey((rows, chainId) =>
      switch rows->Array.get(0) {
      | Some(first) =>
        let removedInFlight =
          lanes->Array.some(lane =>
            lane.chainId === chainId &&
              lane.rows->Set.values->Iterator.toArray->Array.some(row => row.isCancelled)
          )
        if !removedInFlight {
          rows->Array.forEach(row =>
            if row.checkpointId === first.checkpointId && !row.isAttempting && !row.isBackingOff {
              state->start(row)
            }
          )
        }
      | None => ()
      }
    )
    lanes->Array.forEach(lane => {
      let gate = loop->gateOf(~chainId=lane.chainId)
      lane.rows->Set.forEach(row =>
        if row->canStart(~gate) {
          state->start(row)
        }
      )
    })
  }
  state->wakeDrainWaiters
}

and start = (state: HostState.t, row: row) => {
  row.isAttempting = true
  let inMemTable =
    state
    ->HostState.effectState
    ->EffectState.getTable(~effect=row.lane.effect, ~scope=Chain(row.lane.chainId))
  LoadLayer.executeWithRateLimit(
    ~effectArgs=[row],
    ~inMemTable,
    ~call=row => state->attempt(row, ~inMemTable),
    ~isFromQueue=false,
  )->ignore
}

and attempt = async (
  state: HostState.t,
  row: row,
  ~inMemTable: EffectState.effectCacheInMemTable,
) =>
  if !(state->HostState.isStopped) {
    let clock = state->HostState.clock
    let loop = state->HostState.deliveries
    let {effect, chainId} = row.lane
    let (timeoutMs, backoff, giveUpAfterMs) = switch effect.mode {
    | DurableDeliveryAfterCommit({timeoutMs, backoff, giveUpAfterMs}) => (
        timeoutMs,
        backoff,
        giveUpAfterMs,
      )
    | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
      JsError.throwWithMessage(`Internal error: effect "${effect.name}" is not a delivery.`)
    }
    let logger = state->rowLogger(row)
    row.attemptCount = row.attemptCount + 1
    let firstAttemptedAt = switch row.firstAttemptedAt {
    | Some(at) => at
    | None =>
      let at = clock.wallTime()
      row.firstAttemptedAt = Some(at)
      at
    }
    let run: RunScope.deliveryRun = {
      effectName: effect.name,
      chainLogger: (state->HostState.getChain(~chainId)).logger,
    }
    let outcome = await LoadLayer.runWithTimeout(
      ~effect,
      ~timeoutMs=Some(timeoutMs),
      ~stats=inMemTable.stats,
      ~clock,
      () =>
        RunScope.enterDelivery(run, () =>
          effect.handler({
            input: row.input,
            context: contextOf(logger, ~chainId),
          })
        ),
    )
    row.isAttempting = false
    switch outcome {
    | Ok(_) =>
      state->removeRow(row)
      loop.outcomes.succeeded->Array.push({row, firstAttemptedAt, error: None})->ignore
    | Error(exn) =>
      let error = exn->errorText
      let failingForMs = clock.wallTime() -. firstAttemptedAt
      if row.isCancelled {
        state->removeRow(row)
        loop.outcomes.failed->Array.push({row, firstAttemptedAt, error: Some(error)})->ignore
      } else {
        switch giveUpAfterMs {
        | Some(giveUpAfterMs) if failingForMs >= giveUpAfterMs =>
          state->removeRow(row)
          loop.outcomes.givenUp->Array.push({row, firstAttemptedAt, error: Some(error)})->ignore
          logger->Logger.warn(
            `Effect "${effect.name}" gave up on a delivery: "retry.giveUpAfter" of ${EffectOptions.formatDuration(
                giveUpAfterMs,
              )} passed since its first attempt. ${givenUpTail}`,
            ~params={"err": exn},
          )
        | _ =>
          loop.outcomes.failed->Array.push({row, firstAttemptedAt, error: Some(error)})->ignore
          let waitMs = backoff->LoadLayer.backoffMs(~failures=row.attemptCount)
          row.isBackingOff = true
          switch inMemTable.stats->EffectState.recordRetriedFailure {
          | Some(failedAttemptsNotLogged) =>
            logger->Logger.warn(
              retryWarning(~effectName=effect.name, ~isRollbackBoundary=row.isRollbackBoundary),
              ~params={
                "input": row.inputJson->LoadLayer.cutText(~limit=1000),
                "err": exn,
                "attempt": row.attemptCount,
                "failingForSeconds": (failingForMs /. 1000.)->Math.floor,
                "retryInMillis": waitMs,
                "failedAttemptsNotLogged": failedAttemptsNotLogged,
              },
            )
          | None => ()
          }
          clock.setTimeout(~label="delivery retry", () => state->retry(row), waitMs)->ignore
        }
      }
    }
    state->recordOutcomes->ignore
    if row.isRollbackBoundary || row.isCancelled {
      state->pump
    } else {
      if state->isSending {
        state->readIfLow(row.lane)
      }
      state->wakeDrainWaiters
    }
  }

// A failed row's backoff passed. Held back by a gate or a pause, it is started
// by the pump that lifts it.
and retry = (state: HostState.t, row: row) => {
  row.isBackingOff = false
  if row.isRollbackBoundary {
    state->pump
  } else if (
    state->isSending &&
    row.lane.rows->Set.has(row) &&
    row->canStart(~gate=state->HostState.deliveries->gateOf(~chainId=row.lane.chainId))
  ) {
    state->start(row)
  }
}

// Fills a lane's window from storage. A commit while the read is on its way
// leaves its rows to the next read, which starts past the cursor.
and read = async (state: HostState.t, lane: lane) => {
  lane.isReading = true
  lane.hasMore = false
  let rollbacks = lane.rollbacks
  let limit = windowSize - lane.rows->Set.size
  let storage = state->HostState.storage
  let read = await state->ConnectionRetry.retryUntilReachable(~operation="pending deliveries", () =>
    storage.readPendingDeliveries(
      ~effectId=lane.effectId,
      ~chainId=lane.chainId,
      ~after=lane.cursor,
      ~limit,
    )
  )
  lane.isReading = false
  switch read {
  | Some(_) if lane.rollbacks !== rollbacks => lane.hasMore = true
  | Some(stored) =>
    switch lane->rowsOf(stored) {
    | Error(error) => state->failOnInputMismatch(~effect=lane.effect, error)
    | Ok(rows) =>
      rows->Array.forEach(row => lane.rows->Set.add(row))
      switch stored->Array.at(-1) {
      | Some(last) => lane.cursor = Some((last.checkpointId, last.index))
      | None => ()
      }
      if stored->Array.length >= limit {
        lane.hasMore = true
      }
    }
  | None => lane.hasMore = true
  }
  state->pump
}

// Fails on the first input the effect's schema no longer parses.
and rowsOf = (lane: lane, stored: array<StorageClient.storedDelivery>) =>
  switch stored->Array.map(stored => lane->rowOf(stored)) {
  | exception S.Raised(error) => Error(error)
  | rows => Ok(rows)
  }

and rowOf = (lane: lane, stored: StorageClient.storedDelivery): row => {
  lane,
  checkpointId: stored.checkpointId,
  index: stored.index,
  isRollbackBoundary: stored.isRollbackBoundary,
  input: stored.input->S.parseJsonStringOrThrow(lane.effect.input),
  inputJson: stored.input,
  attemptCount: stored.attemptCount,
  firstAttemptedAt: stored.firstAttemptedAt->Nullable.toOption,
  isBackingOff: false,
  isAttempting: false,
  isCancelled: false,
}

let laneFor = (state: HostState.t, ~effect: Internal.effect, ~effectId, ~chainId) => {
  let loop = state->HostState.deliveries
  let key = laneKey(~effectId, ~chainId)
  switch loop.lanes->Map.get(key) {
  | Some(lane) => lane
  | None =>
    let lane = {
      effect,
      effectId,
      chainId,
      rows: Set.make(),
      cursor: None,
      hasMore: false,
      isReading: false,
      rollbacks: 0,
    }
    loop.lanes->Map.set(key, lane)
    lane
  }
}

// Saved deliveries the code no longer creates an effect for can't be sent,
// so the start stops rather than leave them behind unnoticed.
let removedEffectsError = (state: HostState.t) => {
  let created = state->deliveryEffects->Array.map(effect => effect.name)
  switch state.pendingDeliveriesAtStart->Array.filter(({effectName}) =>
    !(created->Array.includes(effectName))
  ) {
  | [] => None
  | removed =>
    removed
    ->Array.map(({effectName, count}) => {
      let (deliveries, they, them) =
        count === 1
          ? ("1 saved delivery belongs", "it", "it")
          : (`${count->Int.toString} saved deliveries belong`, "they", "them")
      `${deliveries} to "${effectName}", an effect this code no longer creates with mode "${EffectOptions.deliveryMode}", so ${they} can't be sent. Create "${effectName}" again so it sends ${them}, and remove the effect only once it has no saved deliveries left. To drop ${them} instead, give "${effectName}" a function that does nothing.`
    })
    ->Array.joinUnsafe(" ")
    ->Some
  }
}

// Registers the effects and reads what the chains still have to send. The
// first write that saves a delivery waits for it: a delivery is saved under its
// effect's id.
let start = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  switch state->removedEffectsError {
  | Some(message) => state->fail(message)
  | None
    if state.runsDeliveries &&
    loop.state === Idle &&
    state->deliveryEffects->Utils.Array.notEmpty => {
      let run = async () => {
        let storage = state->HostState.storage
        let effects = state->HostState.effects
        let resumed = await state->ConnectionRetry.retryUntilReachable(
          ~operation="effects registration",
          () =>
            storage.resumeEffects(
              ~effects=effects->Array.map((effect): StorageClient.effectRegistration => {
                name: effect.name,
                mode: effect.mode->Envio.modeName,
              }),
              ~chainIds=state->chainIds,
            ),
        )
        switch resumed {
        | None => ()
        | Some({effects: stored, pending, rollbackBoundaries}) =>
          stored->Array.forEach(stored => loop.effectIds->Map.set(stored.name, stored.id))
          let deliveryEffectById = Map.make()
          state
          ->deliveryEffects
          ->Array.forEach(effect =>
            switch loop.effectIds->Map.get(effect.name) {
            | Some(effectId) => deliveryEffectById->Map.set(effectId, effect)
            | None => ()
            }
          )
          // The start refused any pending row of an effect the code doesn't
          // create, so every one has its effect here.
          pending->Array.forEach(({effectId, chainId}) =>
            switch deliveryEffectById->Map.get(effectId) {
            | Some(effect) => (state->laneFor(~effect, ~effectId, ~chainId)).hasMore = true
            | None => ()
            }
          )
          rollbackBoundaries->Array.forEach(stored =>
            switch deliveryEffectById->Map.get(stored.effectId) {
            | Some(effect) =>
              let lane = state->laneFor(~effect, ~effectId=stored.effectId, ~chainId=stored.chainId)
              switch lane->rowsOf([stored]) {
              | Ok(rows) =>
                let chainRows = loop.boundaries->Map.get(stored.chainId)->Option.getOr([])
                loop.boundaries->Map.set(stored.chainId, chainRows->Array.concat(rows))
              | Error(error) => state->failOnInputMismatch(~effect, error)
              }
            | None => ()
            }
          )
          loop.state = Running
          state->pump
        }
      }
      loop.state = Starting(run())
    }
  | None => ()
  }
}

// Each delivery the write saves, with the id storage gave its effect.
let toSave = (state: HostState.t, taken: array<(Delivery.queued, Internal.checkpointId, int)>) => {
  let loop = state->HostState.deliveries
  taken->Array.map(((queued, checkpointId, index)): Persistence.delivery => {
    chainId: queued.chainId,
    checkpointId,
    index,
    effectId: switch loop.effectIds->Map.get(queued.effect.name) {
    | Some(effectId) => effectId
    | None =>
      JsError.throwWithMessage(
        `The effect "${queued.effect.name}" was created after the indexer started, so its deliveries can't be saved. Create every effect with mode "${EffectOptions.deliveryMode}" at the top level of a handler file.`,
      )
    },
    isRollbackBoundary: queued.isRollbackBoundary,
    input: queued.inputJson,
    requestedAt: queued.requestedAt,
  })
}

// Holds back every new attempt and read until the rollback's write commits,
// so nothing is sent from a block it removes.
let pause = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.isPaused = true
  state->wakeDrainWaiters
}

// The write committed: the rows of the blocks its rollback removed are
// cancelled, and its deliveries join their lanes.
let onWriteCommitted = (
  state: HostState.t,
  ~saved: array<(Delivery.queued, Persistence.delivery)>,
  ~rollback: option<Persistence.rollback>,
) => {
  let loop = state->HostState.deliveries
  if loop.state === Running {
    switch rollback {
    | Some({floors}) =>
      // Under one shared sequence every chain is listed, with the same floor.
      let floorOf = chainId => floors.checkpointBounds.byChain->Frontier.find(chainId)
      loop.lanes->Map.forEach(lane =>
        switch floorOf(lane.chainId) {
        | Some(floor) =>
          lane.rollbacks = lane.rollbacks + 1
          lane.rows->Set.forEach(row =>
            if row.checkpointId > floor {
              row.isCancelled = true

              // One on its way stays until its attempt ends.
              if !row.isAttempting {
                lane.rows->Set.delete(row)->ignore
              }
            }
          )
        | None => ()
        }
      )
    | None => ()
    }
    // A lane under its window keeps the whole commit, past the window if need
    // be: the batch held it in memory already, and with nothing older left in
    // storage the cursor can move past it. So a lane holds at most a window
    // and one commit.
    let keptCommit = Map.make()
    let keepsCommit = lane =>
      switch keptCommit->Map.get(lane) {
      | Some(keeps) => keeps
      | None =>
        let keeps = !lane.hasMore && !lane.isReading && lane.rows->Set.size < windowSize
        keptCommit->Map.set(lane, keeps)
        keeps
      }
    saved->Array.forEach(((queued, saved)) => {
      let lane =
        state->laneFor(~effect=queued.effect, ~effectId=saved.effectId, ~chainId=saved.chainId)
      let row = {
        lane,
        checkpointId: saved.checkpointId,
        index: saved.index,
        isRollbackBoundary: saved.isRollbackBoundary,
        input: queued.input,
        inputJson: saved.input,
        attemptCount: 0,
        firstAttemptedAt: None,
        isBackingOff: false,
        isAttempting: false,
        isCancelled: false,
      }
      if saved.isRollbackBoundary {
        let rows = loop.boundaries->Map.get(saved.chainId)->Option.getOr([])
        rows->Array.push(row)->ignore
        loop.boundaries->Map.set(saved.chainId, rows)
      } else if lane->keepsCommit {
        lane.rows->Set.add(row)
        lane.cursor = Some((saved.checkpointId, saved.index))
      } else {
        lane.hasMore = true
      }
    })
  }
  if rollback->Option.isSome {
    loop.isPaused = false
  }
  state->pump
}

// Resolves once nothing is left to send, or nothing more can be: a rollback
// holds the loop, or the indexer stopped.
let whenDrained = async (state: HostState.t) => {
  let loop = state->HostState.deliveries
  switch loop.state {
  | Idle => ()
  | Starting(started) => await started
  | Running => ()
  }
  if loop.state === Running {
    await Promise.make((resolve, _) => {
      loop.drainWaiters->Array.push(resolve)->ignore
      state->wakeDrainWaiters
    })
  }
}

// How many deliveries storage still holds pending on the run's chains. The
// start refused any of an effect the code doesn't create.
let pendingCount = async (state: HostState.t) => {
  let storage = state->HostState.storage
  switch await state->ConnectionRetry.retryUntilReachable(~operation="pending deliveries", () =>
    storage.resumeEffects(~effects=[], ~chainIds=state->chainIds)
  ) {
  | Some({pending}) => pending->Array.reduce(0, (total, {count}) => total + count)
  | None => 0
  }
}
