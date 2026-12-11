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

// The most rows one lane holds at a time.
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
  ->Array.every(lane => lane.rows->Utils.Array.isEmpty && !lane.hasMore && !lane.isReading) &&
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
  if row.isRollbackBoundary {
    switch loop.boundaries->Map.get(row.chainId) {
    | Some(rows) =>
      loop.boundaries->Map.set(row.chainId, rows->Array.filter(other => other !== row))
    | None => ()
    }
  } else {
    switch loop.effectIds->Map.get(row.effect.name) {
    | Some(effectId) =>
      switch loop.lanes->Map.get(laneKey(~effectId, ~chainId=row.chainId)) {
      | Some(lane) => lane.rows = lane.rows->Array.filter(other => other !== row)
      | None => ()
      }
    | None => ()
    }
  }
}

let outcomeOf = ({row, error}: Delivery.outcome): StorageClient.deliveryOutcome => {
  chainId: row.chainId,
  checkpointId: row.checkpointId,
  index: row.index,
  attemptCount: row.attemptCount,
  firstAttemptedAt: row.firstAttemptedAt->Option.getOr(0.),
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

let rowLogger = (state: HostState.t, row: row) =>
  (state->HostState.getChain(~chainId=row.chainId)).logger->Logger.withFields({
    "effect": row.effect.name,
  })

// The context a delivery's function gets: there is no handler to read from or
// write to, only the chain it was called on.
let contextOf = (logger, ~chainId) =>
  {
    "log": logger->Logger.asContextLog,
    "chain": {"id": chainId},
  }->(Utils.magic: {..} => Internal.effectContext)

let rec pump = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  if loop.state === Running && !loop.isPaused && !(state->HostState.isStopped) {
    let now = (state->HostState.clock).now()
    loop.lanes
    ->Map.values
    ->Iterator.toArray
    ->Array.forEach(lane =>
      if lane.hasMore && !lane.isReading && lane.rows->Array.length < windowSize / 2 {
        state->read(lane)->ignore
      }
    )
    // The lowest pending onRollback delivery of each chain holds back what
    // comes after it.
    let gates = Map.make()
    loop.boundaries->Map.forEachWithKey((rows, chainId) =>
      switch rows->Array.get(0) {
      | Some(first) =>
        gates->Map.set(chainId, first.checkpointId)
        let removedInFlight =
          loop.lanes
          ->Map.values
          ->Iterator.toArray
          ->Array.some(lane =>
            lane.chainId === chainId &&
              lane.rows->Array.some(row => row.isAttempting && row.isCancelled)
          )
        if !removedInFlight {
          rows->Array.forEach(row =>
            if (
              row.checkpointId === first.checkpointId && !row.isAttempting && row.notBefore <= now
            ) {
              state->start(row)
            }
          )
        }
      | None => ()
      }
    )
    loop.lanes
    ->Map.values
    ->Iterator.toArray
    ->Array.forEach(lane => {
      let gate = gates->Map.get(lane.chainId)
      lane.rows->Array.forEach(row =>
        if (
          !row.isAttempting &&
          !row.isCancelled &&
          row.notBefore <= now &&
          gate->Option.mapOr(true, gate => row.checkpointId < gate)
        ) {
          state->start(row)
        }
      )
    })
  }
  state->wakeDrainWaiters
}

and start = (state: HostState.t, row: row) => {
  row.isAttempting = true
  row.attemptCount = row.attemptCount + 1
  if row.firstAttemptedAt->Option.isNone {
    row.firstAttemptedAt = Some((state->HostState.clock).wallTime())
  }
  let inMemTable =
    state
    ->HostState.effectState
    ->EffectState.getTable(~effect=row.effect, ~scope=Chain(row.chainId))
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
    let (timeoutMs, backoff, giveUpAfterMs) = switch row.effect.mode {
    | DurableDeliveryAfterCommit({timeoutMs, backoff, giveUpAfterMs}) => (
        timeoutMs,
        backoff,
        giveUpAfterMs,
      )
    | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
      JsError.throwWithMessage(`Internal error: effect "${row.effect.name}" is not a delivery.`)
    }
    let logger = state->rowLogger(row)
    let outcome = switch row.input->S.parseJsonStringOrThrow(row.effect.input) {
    | exception exn => Error(#badInput(exn))
    | input =>
      let run: RunScope.deliveryRun = {
        effectName: row.effect.name,
        chainLogger: (state->HostState.getChain(~chainId=row.chainId)).logger,
      }
      switch await LoadLayer.runWithTimeout(
        ~effect=row.effect,
        ~timeoutMs=Some(timeoutMs),
        ~stats=inMemTable.stats,
        ~clock,
        () =>
          RunScope.enterDelivery(run, () =>
            row.effect.handler({
              input,
              context: contextOf(logger, ~chainId=row.chainId),
            })
          ),
      ) {
      | Ok(_) => Ok()
      | Error(exn) => Error(#failed(exn))
      }
    }
    row.isAttempting = false
    switch outcome {
    | Ok() =>
      state->removeRow(row)
      loop.outcomes.succeeded->Array.push({row, error: None})->ignore
    | Error(#badInput(exn)) =>
      state->removeRow(row)
      loop.outcomes.givenUp->Array.push({row, error: Some(exn->errorText)})->ignore
      logger->Logger.warn(
        `Effect "${row.effect.name}" gave up on a delivery: its saved input no longer matches the effect's "input" schema. ${givenUpTail}`,
        ~params={"err": exn->Utils.prettifyExn},
      )
    | Error(#failed(exn)) =>
      let error = exn->errorText
      let failingForMs = clock.wallTime() -. row.firstAttemptedAt->Option.getOr(clock.wallTime())
      if row.isCancelled {
        state->removeRow(row)
        loop.outcomes.failed->Array.push({row, error: Some(error)})->ignore
      } else {
        switch giveUpAfterMs {
        | Some(giveUpAfterMs) if failingForMs >= giveUpAfterMs =>
          state->removeRow(row)
          loop.outcomes.givenUp->Array.push({row, error: Some(error)})->ignore
          logger->Logger.warn(
            `Effect "${row.effect.name}" gave up on a delivery: "retry.giveUpAfter" of ${EffectOptions.formatDuration(
                giveUpAfterMs,
              )} passed since its first attempt. ${givenUpTail}`,
            ~params={"err": exn},
          )
        | _ =>
          loop.outcomes.failed->Array.push({row, error: Some(error)})->ignore
          let waitMs = backoff->LoadLayer.backoffMs(~failures=row.attemptCount)
          row.notBefore = clock.now() +. waitMs->Int.toFloat
          switch inMemTable.stats->EffectState.recordRetriedFailure {
          | Some(failedAttemptsNotLogged) =>
            logger->Logger.warn(
              retryWarning(~effectName=row.effect.name, ~isRollbackBoundary=row.isRollbackBoundary),
              ~params={
                "input": row.input->LoadLayer.cutText(~limit=1000),
                "err": exn,
                "attempt": row.attemptCount,
                "failingForSeconds": (failingForMs /. 1000.)->Math.floor,
                "retryInMillis": waitMs,
                "failedAttemptsNotLogged": failedAttemptsNotLogged,
              },
            )
          | None => ()
          }
          clock.setTimeout(~label="delivery retry", () => state->pump, waitMs)->ignore
        }
      }
    }
    state->recordOutcomes->ignore
    state->pump
  }

// Fills a lane's window from storage. A commit while the read is on its way
// leaves its rows to the next read, which starts past the cursor.
and read = async (state: HostState.t, lane: lane) => {
  lane.isReading = true
  lane.hasMore = false
  let rollbacks = lane.rollbacks
  let limit = windowSize - lane.rows->Array.length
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
    stored->Array.forEach(stored => lane.rows->Array.push(lane->rowOf(stored))->ignore)
    switch stored->Array.at(-1) {
    | Some(last) => lane.cursor = Some((last.checkpointId, last.index))
    | None => ()
    }
    if stored->Array.length >= limit {
      lane.hasMore = true
    }
  | None => lane.hasMore = true
  }
  state->pump
}

and rowOf = (lane: lane, stored: StorageClient.storedDelivery): row => {
  effect: lane.effect,
  chainId: stored.chainId,
  checkpointId: stored.checkpointId,
  index: stored.index,
  isRollbackBoundary: stored.isRollbackBoundary,
  input: stored.input,
  attemptCount: stored.attemptCount,
  firstAttemptedAt: stored.firstAttemptedAt->Nullable.toOption,
  notBefore: 0.,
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
      rows: [],
      cursor: None,
      hasMore: false,
      isReading: false,
      rollbacks: 0,
    }
    loop.lanes->Map.set(key, lane)
    lane
  }
}

let plural = (count, ~one, ~many) => `${count->Int.toString} ${count === 1 ? one : many}`

// Registers the effects and reads what the chains still have to send. The
// first write that saves a delivery waits for it: a delivery is saved under its
// effect's id. Code that creates no delivery skips it, so the deliveries of an
// effect removed with the last one are left pending without a warning.
let start = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  if state.runsDeliveries && loop.state === Idle && state->deliveryEffects->Utils.Array.notEmpty {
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
        let removedCounts = Map.make()
        pending->Array.forEach(({effectId, chainId, count}) =>
          switch deliveryEffectById->Map.get(effectId) {
          | Some(effect) => (state->laneFor(~effect, ~effectId, ~chainId)).hasMore = true
          | None =>
            removedCounts->Map.set(
              effectId,
              removedCounts->Map.get(effectId)->Option.getOr(0) + count,
            )
          }
        )
        stored->Array.forEach(stored =>
          switch removedCounts->Map.get(stored.id) {
          | Some(count) =>
            state
            ->HostState.logger
            ->Logger.warn(
              `${plural(
                  count,
                  ~one="saved delivery belongs",
                  ~many="saved deliveries belong",
                )} to "${stored.name}", an effect this code no longer creates with mode "${EffectOptions.deliveryMode}". They stay pending in the table "envio_deliveries" and are not sent. Restore the effect under that name to send them.`,
            )
          | None => ()
          }
        )
        rollbackBoundaries->Array.forEach(stored =>
          switch deliveryEffectById->Map.get(stored.effectId) {
          | Some(effect) =>
            let lane = state->laneFor(~effect, ~effectId=stored.effectId, ~chainId=stored.chainId)
            let rows = loop.boundaries->Map.get(stored.chainId)->Option.getOr([])
            rows->Array.push(lane->rowOf(stored))->ignore
            loop.boundaries->Map.set(stored.chainId, rows)
          | None => ()
          }
        )
        loop.state = Running
        state->pump
      }
    }
    loop.state = Starting(run())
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
    input: queued.input,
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
          lane.rows->Array.forEach(row =>
            if row.checkpointId > floor {
              row.isCancelled = true
            }
          )
          lane.rows = lane.rows->Array.filter(row => !row.isCancelled || row.isAttempting)
        | None => ()
        }
      )
    | None => ()
    }
    saved->Array.forEach(((queued, saved)) => {
      let lane =
        state->laneFor(~effect=queued.effect, ~effectId=saved.effectId, ~chainId=saved.chainId)
      let row = {
        effect: queued.effect,
        chainId: saved.chainId,
        checkpointId: saved.checkpointId,
        index: saved.index,
        isRollbackBoundary: saved.isRollbackBoundary,
        input: saved.input,
        attemptCount: 0,
        firstAttemptedAt: None,
        notBefore: 0.,
        isAttempting: false,
        isCancelled: false,
      }
      if saved.isRollbackBoundary {
        let rows = loop.boundaries->Map.get(saved.chainId)->Option.getOr([])
        rows->Array.push(row)->ignore
        loop.boundaries->Map.set(saved.chainId, rows)
      } else if !lane.hasMore && !lane.isReading && lane.rows->Array.length < windowSize {
        lane.rows->Array.push(row)->ignore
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

// How many deliveries of this code's effects storage still holds pending.
let pendingCount = async (state: HostState.t) => {
  let loop = state->HostState.deliveries
  let storage = state->HostState.storage
  let ids = state->deliveryEffects->Array.filterMap(effect => loop.effectIds->Map.get(effect.name))
  switch await state->ConnectionRetry.retryUntilReachable(~operation="pending deliveries", () =>
    storage.resumeEffects(~effects=[], ~chainIds=state->chainIds)
  ) {
  | Some({pending}) =>
    pending->Array.reduce(0, (total, {effectId, count}) =>
      ids->Array.includes(effectId) ? total + count : total
    )
  | None => 0
  }
}
