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
//
// Only `startOrGiveUp` starts an attempt, from a pump or a row's retry, and
// only while the loop sends to its chain: a row waits for a rate-limit slot as
// `Waiting`, so a rollback, a pause or its `retry.giveUpAfter` reaches it
// before it is sent.

open Delivery

// The most rows one lane reads from storage at a time.
let windowSize = 5000

// Registers the run's effects in storage, each with the id its saved
// deliveries are kept under.
let registerEffects = async (~storage: Persistence.storage, ~effects: array<Internal.effect>) => {
  let ids = await storage.registerEffects(
    ~effects=effects->Array.map((effect): StorageClient.effectRegistration => {
      name: effect.name,
      mode: effect.mode->Envio.modeName,
    }),
  )
  effects->Array.mapWithIndex((effect, index) => (effect, ids->Array.getUnsafe(index)))
}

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
  if loop.drainWaiters->Utils.Array.notEmpty && (state->HostState.isStopped || loop->isDrained) {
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
  {row, attemptCount, firstAttemptedAt, lastAttemptedAt, attemptEndedAt, error}: Delivery.outcome,
): StorageClient.deliveryOutcome => {
  chainId: row.lane.chainId,
  checkpointId: row.checkpointId,
  index: row.index,
  attemptCount,
  firstAttemptedAt,
  lastAttemptedAt,
  attemptEndedAt,
  ?error,
}

let fail = (state: HostState.t, message) =>
  state->HostState.errorExit(
    Utils.Error.make(message)->ErrorHandling.make(~logger=state->HostState.logger, ~msg=message),
  )

// Work the loop starts and doesn't wait for. A failure stops the indexer, as
// a failed write does.
let inBackground = (state: HostState.t, work: promise<unit>, ~operation) =>
  work
  ->Promise.catch(exn => {
    state->HostState.errorExit(
      exn->ErrorHandling.make(
        ~logger=state->HostState.logger,
        ~msg=`Sending deliveries failed to ${operation}, so the indexer stopped. Restart it: every delivery not yet sent stays saved, and the next run sends it.`,
      ),
    )
    Promise.resolve()
  })
  ->ignore

// The failures a write records: each row's latest. A slow write leaves
// several outcomes of one row to the next; an UPDATE matching a row twice
// keeps either. The failures run first, so a row the same write finishes
// keeps its last error and gets its final attempt from the finishing one.
let latestFailures = (failed: array<Delivery.outcome>) => {
  let byRow = Map.make()
  failed->Array.forEach((outcome: Delivery.outcome) => byRow->Map.set(outcome.row, outcome))
  byRow->Map.values->Iterator.toArray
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
    let storage = state->HostState.storage
    let _ = await state->ConnectionRetry.retryUntilReachable(~operation="delivery outcomes", () =>
      storage.recordDeliveryOutcomes(
        ~succeeded=succeeded->Array.map(outcomeOf),
        ~failed=failed->latestFailures->Array.map(outcomeOf),
        ~givenUp=givenUp->Array.map(outcomeOf),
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

// A rollback on its way may remove the chain's rows.
let isPaused = (loop: Delivery.t, ~chainId) =>
  switch loop.state {
  | Paused({chains}) => chains->Array.includes(chainId)
  | Idle | Sending => false
  }

let isSending = (state: HostState.t, ~chainId) => {
  let loop = state->HostState.deliveries
  switch loop.state {
  | Sending | Paused(_) => !(loop->isPaused(~chainId)) && !(state->HostState.isStopped)
  | Idle => false
  }
}

let isWaiting = (row: row) =>
  switch row.state {
  | Waiting => true
  | Attempting(_) | BackingOff => false
  }

let inMemTableOf = (state: HostState.t, lane: lane) =>
  state
  ->HostState.effectState
  ->EffectState.getTable(~effect=lane.effect, ~scope=Chain(lane.chainId))

// The lowest pending onRollback delivery of a chain holds back what comes
// after it.
let gateOf = (loop: Delivery.t, ~chainId) =>
  loop.boundaries
  ->Map.get(chainId)
  ->Option.flatMap(rows => rows->Array.get(0))
  ->Option.map(first => first.checkpointId)

// The onRollback deliveries of the lane that may start: those of the chain's
// lowest pending onRollback checkpoint, once the attempts of the blocks its
// rollback removed have ended.
let startableBoundaries = (loop: Delivery.t, lane: lane) =>
  switch loop.boundaries->Map.get(lane.chainId) {
  | Some(rows) =>
    switch rows->Array.get(0) {
    | Some(first)
      if !(
        loop.lanes
        ->Map.values
        ->Iterator.toArray
        ->Array.some(other => other.chainId === lane.chainId && other.removedAttempting > 0)
      ) =>
      rows->Array.filter(row =>
        row.lane === lane && row.checkpointId === first.checkpointId && row->isWaiting
      )
    | _ => []
    }
  | None => []
  }

// Moves the effect's queue metric by what changed in the lane: every pending
// row counts until its attempt starts, whether it waits for a rate-limit
// slot, a gate, its retry's backoff or a read from storage.
let syncQueue = (state: HostState.t, lane: lane) => {
  let loop = state->HostState.deliveries
  let boundaries =
    loop.boundaries
    ->Map.get(lane.chainId)
    ->Option.mapOr(0, rows => rows->Array.filter(row => row.lane === lane)->Array.length)
  let pending = lane.rows->Set.size - lane.removedAttempting + boundaries + lane.unread
  let count = pending - lane.attempting
  let change = count - lane.countedInQueue
  if change !== 0 {
    (state->inMemTableOf(lane)).stats->EffectState.queueChanged(~by=change)
  }
  lane.countedInQueue = count
}

let changeUnread = (lane: lane, ~by) => {
  lane.unread = lane.unread + by
  lane.unreadChangeSinceRecount = lane.unreadChangeSinceRecount + by
}

// The row's `retry.giveUpAfter`, once that long passed since its first
// attempt: checked when an attempt fails and before one starts, so no attempt
// starts past it.
let passedGiveUpAfter = (row: row, ~now) =>
  switch (row.lane.options.giveUpAfterMs, row.firstAttemptedAt) {
  | (Some(giveUpAfterMs), Some(firstAttemptedAt))
    if now -. firstAttemptedAt >= giveUpAfterMs->Int.toFloat =>
    Some(giveUpAfterMs)
  | _ => None
  }

// Ends the row with `outcome`.
let giveUp = (state: HostState.t, outcome: Delivery.outcome, ~giveUpAfterMs) => {
  state->removeRow(outcome.row)
  (state->HostState.deliveries).outcomes.givenUp->Array.push(outcome)->ignore
  state
  ->rowLogger(outcome.row)
  ->Logger.warn(
    `Effect "${outcome.row.lane.effect.name}" gave up on a delivery: "retry.giveUpAfter" of ${EffectOptions.formatDuration(
        giveUpAfterMs,
      )} passed since its first attempt. ${givenUpTail}`,
    ~params={"err": outcome.error},
  )
}

// One run of an effect's function, ended by its timeout when it has one.
// JavaScript can't stop a timed-out run, so its later outcome is ignored.
let runWithTimeout = (
  ~effect: Internal.effect,
  ~timeoutMs: option<int>,
  ~stats: EffectState.effectStats,
  ~clock: Clock.t,
  run: unit => promise<'output>,
): promise<result<'output, exn>> =>
  Promise.make((resolve, _) => {
    let timerRef = stats->EffectState.startCall
    let timer = ref(None)
    let isSettled = ref(false)
    let settle = outcome =>
      if !isSettled.contents {
        isSettled := true
        timer.contents->Option.forEach(clock.clearTimeout)
        resolve(outcome)
      }
    timeoutMs->Option.forEach(timeoutMs =>
      timer :=
        Some(
          clock.setTimeout(
            ~label="effect timeout",
            () =>
              if !isSettled.contents {
                stats->EffectState.recordTimeout
                settle(Error(EffectAttempt.timeoutError(~effect, ~timeoutMs)))
              },
            timeoutMs,
          ),
        )
    )
    let running = try run() catch {
    | exn => Promise.reject(exn)
    }
    running
    // A timed-out attempt is still running, so it stays active until it settles.
    ->Promise.finally(() => stats->EffectState.endCall(~startTimerRef=timerRef))
    ->Promise.thenResolve(output => settle(Ok(output)))
    ->Utils.Promise.catchResolve(exn => settle(Error(exn->Utils.prettifyExn)))
    ->ignore
  })

// The wait after the n-th failed attempt: min(initial * factor^(n-1), max).
let backoffMs = (backoff: Internal.effectBackoff, ~failures) =>
  Math.min(
    backoff.initialMs->Int.toFloat *. Math.pow(backoff.factor, ~exp=(failures - 1)->Int.toFloat),
    backoff.maxMs->Int.toFloat,
  )->Float.toInt

let rec readIfLow = (state: HostState.t, lane: lane) =>
  if lane.hasMore && !lane.isReading && lane.rows->Set.size < windowSize / 2 {
    state->inBackground(state->read(lane), ~operation="read pending deliveries")
  }

// Starts every row that may start: onRollback deliveries first, then the
// lane's rows in key order, each once the rate limit gives it a slot. A row
// left without one waits for the next window, which pumps the lane again.
and pumpLane = (state: HostState.t, lane: lane) => {
  if state->isSending(~chainId=lane.chainId) {
    let loop = state->HostState.deliveries
    let inMemTable = state->inMemTableOf(lane)
    let hasSlots = ref(true)
    let take = row =>
      if hasSlots.contents && state->isSending(~chainId=lane.chainId) {
        hasSlots := state->startOrGiveUp(row, ~inMemTable)
      }
    loop->startableBoundaries(lane)->Array.forEach(take)
    let gate = loop->gateOf(~chainId=lane.chainId)
    // In key order: no row past the gate, or past the last slot, starts.
    let rows = lane.rows->Set.values
    let isScanning = ref(true)
    while isScanning.contents && hasSlots.contents {
      switch rows->Iterator.next {
      | {value: Some(row)} if gate->Option.mapOr(true, gate => row.checkpointId < gate) =>
        if row->isWaiting {
          take(row)
        }
      | _ => isScanning := false
      }
    }
    if !hasSlots.contents {
      state->waitForWindow(lane, ~inMemTable)
    }
    state->readIfLow(lane)
  }
  state->syncQueue(lane)
}

and waitForWindow = (state: HostState.t, lane: lane, ~inMemTable) =>
  if !lane.waitsForWindow {
    lane.waitsForWindow = true
    state->inBackground(
      inMemTable
      ->EffectState.nextRateLimitWindow
      ->Promise.thenResolve(() => {
        lane.waitsForWindow = false
        state->pumpLane(lane)
      }),
      ~operation="wait for a rate-limit window",
    )
  }

// Runs whenever a gate can lift: on start, after a commit or a rollback, and
// when an onRollback delivery or an attempt of a removed block ends.
and pump = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.lanes->Map.forEach(lane => state->pumpLane(lane))
  state->wakeDrainWaiters
}

// Starts the row in a rate-limit slot, or gives it up if its
// `retry.giveUpAfter` passed. False when the rate limit has no slot left.
and startOrGiveUp = (state: HostState.t, row: row, ~inMemTable) => {
  let now = (state->HostState.clock).wallTime()
  switch row->passedGiveUpAfter(~now) {
  | Some(giveUpAfterMs) =>
    state->giveUp(
      {
        row,
        attemptCount: row.attemptCount,
        firstAttemptedAt: row.firstAttemptedAt->Option.getOr(now),
        lastAttemptedAt: row.lastAttemptedAt->Option.getOr(now),
        attemptEndedAt: now,
        error: None,
      },
      ~giveUpAfterMs,
    )
    state->afterOutcome(row, ~liftsGate=row.isRollbackBoundary)
    true
  | None if inMemTable->EffectState.takeRateLimitSlots(~wanted=1) === 1 =>
    state->start(row, ~inMemTable)
    true
  | None => false
  }
}

and start = (state: HostState.t, row: row, ~inMemTable: EffectState.effectOutputs) => {
  row.state = Attempting({isBlockRemoved: false})
  row.lane.attempting = row.lane.attempting + 1
  state->inBackground(state->attempt(row, ~inMemTable), ~operation="send a delivery")
}

and attempt = async (state: HostState.t, row: row, ~inMemTable: EffectState.effectOutputs) => {
  let {effect, chainId} = row.lane
  switch row.inputJson->S.parseJsonStringOrThrow(effect.input) {
  | exception S.Raised(error) =>
    row.state = Waiting
    row.lane.attempting = row.lane.attempting - 1
    state->failOnInputMismatch(~effect, error)
  | input =>
    let clock = state->HostState.clock
    let loop = state->HostState.deliveries
    let {timeoutMs, backoff} = row.lane.options
    let logger = state->rowLogger(row)
    row.attemptCount = row.attemptCount + 1
    let attemptedAt = clock.wallTime()
    row.lastAttemptedAt = Some(attemptedAt)
    let firstAttemptedAt = switch row.firstAttemptedAt {
    | Some(at) => at
    | None =>
      row.firstAttemptedAt = Some(attemptedAt)
      attemptedAt
    }
    let outcome = await runWithTimeout(
      ~effect,
      ~timeoutMs=Some(timeoutMs),
      ~stats=inMemTable.stats,
      ~clock,
      () =>
        RunScope.enterDelivery({logger: logger}, () =>
          effect.handler({
            input,
            context: contextOf(logger, ~chainId),
          })
        ),
    )
    let isBlockRemoved = switch row.state {
    | Attempting({isBlockRemoved}) => isBlockRemoved
    | Waiting | BackingOff => false
    }
    if isBlockRemoved {
      row.lane.removedAttempting = row.lane.removedAttempting - 1
    } else {
      row.lane.attempting = row.lane.attempting - 1
    }
    let outcomeWith = (~error): Delivery.outcome => {
      row,
      attemptCount: row.attemptCount,
      firstAttemptedAt,
      lastAttemptedAt: attemptedAt,
      attemptEndedAt: clock.wallTime(),
      error,
    }
    switch outcome {
    | Ok(_) =>
      state->removeRow(row)
      loop.outcomes.succeeded
      ->Array.push(outcomeWith(~error=None))
      ->ignore
    | Error(exn) =>
      let error = exn->errorText
      if isBlockRemoved {
        state->removeRow(row)
        loop.outcomes.failed
        ->Array.push(outcomeWith(~error=Some(error)))
        ->ignore
      } else {
        let failure = outcomeWith(~error=Some(error))
        switch row->passedGiveUpAfter(~now=clock.wallTime()) {
        | Some(giveUpAfterMs) => state->giveUp(failure, ~giveUpAfterMs)
        | None =>
          loop.outcomes.failed->Array.push(failure)->ignore
          let waitMs = backoff->backoffMs(~failures=row.attemptCount)
          row.state = BackingOff
          switch inMemTable.stats->EffectState.recordRetriedFailure {
          | Some(failedAttemptsNotLogged) =>
            logger->Logger.warn(
              retryWarning(~effectName=effect.name, ~isRollbackBoundary=row.isRollbackBoundary),
              ~params={
                "input": row.inputJson->EffectAttempt.cutText(~limit=1000),
                "err": exn,
                "attempt": row.attemptCount,
                "failingForSeconds": ((clock.wallTime() -. firstAttemptedAt) /. 1000.)->Math.floor,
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
    state->afterOutcome(row, ~liftsGate=row.isRollbackBoundary || isBlockRemoved)
  }
}

// Writes the outcome back, and lets what waited on the row go on: an
// onRollback delivery or a removed block's attempt holds the chain's gate.
and afterOutcome = (state: HostState.t, row: row, ~liftsGate) => {
  state->inBackground(state->recordOutcomes, ~operation="record delivery outcomes")
  state->syncQueue(row.lane)
  if liftsGate {
    state->pump
  } else {
    if state->isSending(~chainId=row.lane.chainId) {
      state->readIfLow(row.lane)
    }
    state->wakeDrainWaiters
  }
}

// A failed row's backoff passed. One a rollback removed meanwhile is gone;
// one held back by a pause is started by the pump that lifts it, and one
// without a rate-limit slot by the next window's. No onRollback delivery
// gates it: its attempt started below the gate, and a later one is saved past
// every row.
and retry = (state: HostState.t, row: row) =>
  switch row.state {
  | BackingOff =>
    row.state = Waiting
    let lane = row.lane
    if row.isRollbackBoundary {
      state->pump
    } else if lane.rows->Set.has(row) {
      if state->isSending(~chainId=lane.chainId) {
        let inMemTable = state->inMemTableOf(lane)
        if !(state->startOrGiveUp(row, ~inMemTable)) {
          state->waitForWindow(lane, ~inMemTable)
        }
      }
      state->syncQueue(lane)
    }
  | Waiting | Attempting(_) => ()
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
  // A rollback on its way may have written already, so the rows can include
  // replayed ones whose commit the lane hears of with the rollback's: read
  // again after it.
  | Some(_)
    if lane.rollbacks !== rollbacks ||
      state->HostState.deliveries->isPaused(~chainId=lane.chainId) =>
    lane.hasMore = true
  | Some(stored) =>
    stored->Array.forEach(stored => lane.rows->Set.add(lane->rowOf(stored)))
    // Rows past the ones `unread` counts come from a commit the run is not
    // told of yet, whose notification leaves them out.
    lane->changeUnread(~by=-Pervasives.min(stored->Array.length, lane.unread))
    switch stored->Array.at(-1) {
    | Some(last) => lane.cursor = Some((last.checkpointId, last.index))
    | None => ()
    }
    if stored->Array.length >= limit {
      lane.hasMore = true
    }
  | None => lane.hasMore = true
  }
  state->pumpLane(lane)
  state->wakeDrainWaiters
}

and rowOf = (lane: lane, stored: StorageClient.storedDelivery): row => {
  lane,
  checkpointId: stored.checkpointId,
  index: stored.index,
  isRollbackBoundary: stored.isRollbackBoundary,
  inputJson: stored.input,
  attemptCount: stored.attemptCount,
  firstAttemptedAt: stored.firstAttemptedAt->Nullable.toOption,
  lastAttemptedAt: stored.lastAttemptedAt->Nullable.toOption,
  state: Waiting,
}

let laneFor = (state: HostState.t, ~effectId, ~chainId) => {
  let loop = state->HostState.deliveries
  let key = laneKey(~effectId, ~chainId)
  switch loop.lanes->Map.get(key) {
  | Some(lane) => Some(lane)
  | None =>
    loop.deliveryEffects
    ->Map.get(effectId)
    ->Option.map(((effect, options)) => {
      let lane = {
        effect,
        options,
        effectId,
        chainId,
        rows: Set.make(),
        cursor: None,
        hasMore: false,
        isReading: false,
        rollbacks: 0,
        removedAttempting: 0,
        waitsForWindow: false,
        unread: 0,
        unreadChangeSinceRecount: 0,
        attempting: 0,
        countedInQueue: 0,
      }
      loop.lanes->Map.set(key, lane)
      lane
    })
  }
}

// Saved deliveries the code no longer creates an effect for can't be sent,
// so the start stops rather than leave them behind unnoticed.
let removedEffectsError = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  let {effects, pending, rollbackBoundaries} = state->HostState.resumedEffects
  let countByName = Map.make()
  pending
  ->Array.map(({effectId, count}) => (effectId, count))
  ->Array.concat(rollbackBoundaries->Array.map(({effectId}) => (effectId, 1)))
  ->Array.forEach(((effectId, count)) =>
    if !(loop.deliveryEffects->Map.has(effectId)) {
      let name = switch effects->Array.find(stored => stored.id === effectId) {
      | Some({name}) => name
      | None => `the effect with id ${effectId->Int.toString}`
      }
      countByName->Map.set(name, countByName->Map.get(name)->Option.getOr(0) + count)
    }
  )
  switch countByName->Map.entries->Iterator.toArray {
  | [] => None
  | removed =>
    removed
    ->Array.toSorted(((a, _), (b, _)) => String.compare(a, b))
    ->Array.map(((effectName, count)) => {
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

// Starts sending from what the start read: a lane for every effect and chain
// with pending deliveries, and the pending onRollback deliveries.
let start = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  if state->HostState.runsDeliveries && loop.state === Idle {
    state
    ->HostState.effectIds
    ->Map.forEachWithKey((effectId, effect) =>
      switch effect.mode {
      | DurableDeliveryAfterCommit(options) =>
        loop.deliveryEffects->Map.set(effectId, (effect, options))
      | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput => ()
      }
    )
    switch state->removedEffectsError {
    | Some(message) => state->fail(message)
    | None =>
      let {pending, rollbackBoundaries} = state->HostState.resumedEffects
      pending->Array.forEach(({effectId, chainId, count}) =>
        state
        ->laneFor(~effectId, ~chainId)
        ->Option.forEach(lane => {
          lane.hasMore = true
          lane.unread = count
        })
      )
      rollbackBoundaries->Array.forEach(stored =>
        state
        ->laneFor(~effectId=stored.effectId, ~chainId=stored.chainId)
        ->Option.forEach(lane => {
          let rows = loop.boundaries->Map.get(stored.chainId)->Option.getOr([])
          rows->Array.push(lane->rowOf(stored))->ignore
          loop.boundaries->Map.set(stored.chainId, rows)
        })
      )
      loop.state = Sending
      state->pump
    }
  }
}

// A rollback cancelled the lane's rows past `upTo` in storage, those past the
// cursor included, which the lane can't count itself. Rows up to `upTo`
// change only by reads, and later commits save rows past it, so the count
// plus what reads and commits changed meanwhile is the lane's unread rows. A
// later rollback starts a recount of its own.
let recountUnread = (state: HostState.t, lane: lane, ~upTo) => {
  let rollbacks = lane.rollbacks
  let after = lane.cursor
  lane.unreadChangeSinceRecount = 0
  let storage = state->HostState.storage
  state->inBackground(
    (
      async () => {
        let count = await state->ConnectionRetry.retryUntilReachable(
          ~operation="pending deliveries",
          () =>
            storage.countPendingDeliveries(
              ~effectId=lane.effectId,
              ~chainId=lane.chainId,
              ~after,
              ~upTo,
            ),
        )
        switch count {
        | Some(count) if lane.rollbacks === rollbacks =>
          lane.unread = count + lane.unreadChangeSinceRecount
          state->syncQueue(lane)
        | _ => ()
        }
      }
    )(),
    ~operation="count pending deliveries",
  )
}

// Holds back every new attempt and read of the chains the rollback may take
// back until its write commits, so nothing is sent from a block it removes.
// Under one shared checkpoint sequence that is every chain; with a counter
// per chain the reorg chain alone, as the rollback's floors say.
let pause = (state: HostState.t, ~reorgChainId) => {
  let loop = state->HostState.deliveries
  let config = state->HostState.config
  let chains = switch config.checkpointSequence {
  | SharedAcrossChains => config.chainMap->ChainMap.keys
  | PerChain => [reorgChainId]
  }
  switch loop.state {
  | Idle => ()
  | Sending => loop.state = Paused({chains, isPreparingRollback: true})
  // A rollback prepared before this one's write still removes its rows.
  | Paused({chains: paused}) =>
    loop.state = Paused({
      chains: paused->Array.concat(
        chains->Array.filter(chainId => !(paused->Array.includes(chainId))),
      ),
      isPreparingRollback: true,
    })
  }
}

// The rollback's diff is armed for the next write, whose commit resumes
// sending.
let rollbackArmed = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  switch loop.state {
  | Paused({chains}) => loop.state = Paused({chains, isPreparingRollback: false})
  | Idle | Sending => ()
  }
}

// The write committed: the rows of the blocks its rollback removed leave their
// lanes, and its deliveries join theirs.
let onWriteCommitted = (
  state: HostState.t,
  ~saved: array<Persistence.delivery>,
  // The floors of the rollback the write carried.
  ~rollbackBounds: option<Frontier.t>,
) => {
  let loop = state->HostState.deliveries
  if loop.state !== Idle {
    switch rollbackBounds {
    | Some(bounds) =>
      // Under one shared sequence every chain is listed, with the same floor.
      let floorOf = chainId => bounds->Frontier.find(chainId)
      loop.lanes->Map.forEach(lane =>
        switch floorOf(lane.chainId) {
        | Some(floor) =>
          lane.rollbacks = lane.rollbacks + 1
          lane.rows->Set.forEach(row =>
            if row.checkpointId > floor {
              switch row.state {
              // One on its way stays until its attempt ends.
              | Attempting({isBlockRemoved: false}) =>
                row.state = Attempting({isBlockRemoved: true})
                lane.attempting = lane.attempting - 1
                lane.removedAttempting = lane.removedAttempting + 1
              | Attempting({isBlockRemoved: true}) => ()
              | Waiting | BackingOff => lane.rows->Set.delete(row)->ignore
              }
            }
          )
          if lane.unread > 0 {
            state->recountUnread(lane, ~upTo=floor)
          }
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
    saved->Array.forEach(saved =>
      switch state->laneFor(~effectId=saved.effectId, ~chainId=saved.chainId) {
      | None =>
        JsError.throwWithMessage(
          `Internal error: a delivery was saved under the effect id ${saved.effectId->Int.toString}, which no delivery effect of this run has.`,
        )
      | Some(lane) =>
        let row = {
          lane,
          checkpointId: saved.checkpointId,
          index: saved.index,
          isRollbackBoundary: saved.isRollbackBoundary,
          inputJson: saved.input,
          attemptCount: 0,
          firstAttemptedAt: None,
          lastAttemptedAt: None,
          state: Waiting,
        }
        let isRead = switch lane.cursor {
        | Some((checkpointId, index)) =>
          saved.checkpointId < checkpointId ||
            (saved.checkpointId === checkpointId && saved.index <= index)
        | None => false
        }
        if saved.isRollbackBoundary {
          let rows = loop.boundaries->Map.get(saved.chainId)->Option.getOr([])
          rows->Array.push(row)->ignore
          loop.boundaries->Map.set(saved.chainId, rows)
        } else if isRead {
          // A read from storage saw the commit before the run was told of it
          // and took the row: it is in the lane, and `unread` never counted it.
          ()
        } else if lane->keepsCommit {
          lane.rows->Set.add(row)
          lane.cursor = Some((saved.checkpointId, saved.index))
        } else {
          lane.hasMore = true
          lane->changeUnread(~by=1)
        }
      }
    )
  }

  // A rollback started while this write was on its way removes rows of its
  // own, so sending waits for the write that carries it.
  switch loop.state {
  | Paused({isPreparingRollback: false}) if rollbackBounds->Option.isSome => loop.state = Sending
  | Idle | Sending | Paused(_) => ()
  }
  state->pump
}

// Resolves once nothing is left to send, or nothing more can be: the indexer
// stopped. Only asked once indexing reached the end block, when no rollback
// can come.
let whenDrained = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  switch loop.state {
  | Idle => Promise.resolve()
  | Sending | Paused(_) =>
    Promise.make((resolve, _) => {
      loop.drainWaiters->Array.push(resolve)->ignore
      state->wakeDrainWaiters
    })
  }
}
