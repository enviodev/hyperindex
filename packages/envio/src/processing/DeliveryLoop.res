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
// Only `pumpLane` starts an attempt, and only while the loop sends: a row
// waits for a rate-limit slot as `Waiting`, so a rollback or a pause reaches
// it before it is sent.

open Delivery

// The most rows one lane reads from storage at a time.
let windowSize = 5000

let isDeliveryEffect = (effect: Internal.effect) =>
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) => true
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput => false
  }

// Registers the run's effects in storage, each with the id its saved
// deliveries are kept under.
let registerEffects = async (~storage: Persistence.storage, ~effects: array<Internal.effect>) => {
  let stored = await storage.registerEffects(
    ~effects=effects->Array.map((effect): StorageClient.effectRegistration => {
      name: effect.name,
      mode: effect.mode->Envio.modeName,
    }),
  )
  effects->Array.mapWithIndex((effect, index) => (effect, (stored->Array.getUnsafe(index)).id))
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
        ~msg=`The delivery loop failed while it ${operation}`,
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

let isSending = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.state === Running && !loop.isPaused && !(state->HostState.isStopped)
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
  let stats = (state->inMemTableOf(lane)).stats
  if change > 0 {
    stats->EffectState.queueEnqueued(~count=change)
  } else if change < 0 {
    stats->EffectState.queueDequeued(~count=-change)
  }
  lane.countedInQueue = count
}

let changeUnread = (lane: lane, ~by) => {
  lane.unread = lane.unread + by
  lane.unreadChangeSinceRecount = lane.unreadChangeSinceRecount + by
}

let rec readIfLow = (state: HostState.t, lane: lane) =>
  if lane.hasMore && !lane.isReading && lane.rows->Set.size < windowSize / 2 {
    state->inBackground(state->read(lane), ~operation="read pending deliveries")
  }

// Starts every row that may start: onRollback deliveries first, then the
// lane's rows in key order, each once the rate limit gives it a slot. A row
// left without one waits for the next window, which pumps the lane again.
and pumpLane = (state: HostState.t, lane: lane) => {
  if state->isSending {
    let loop = state->HostState.deliveries
    let inMemTable = state->inMemTableOf(lane)
    let hasSlots = ref(true)
    let take = row =>
      if state->isSending {
        if hasSlots.contents && inMemTable->EffectState.takeRateLimitSlots(~wanted=1) === 1 {
          state->start(row, ~inMemTable)
        } else {
          hasSlots := false
        }
      }
    loop->startableBoundaries(lane)->Array.forEach(take)
    let gate = loop->gateOf(~chainId=lane.chainId)
    lane.rows->Set.forEach(row =>
      if row->isWaiting && gate->Option.mapOr(true, gate => row.checkpointId < gate) {
        take(row)
      }
    )
    if !hasSlots.contents && !lane.waitsForWindow {
      lane.waitsForWindow = true
      state->inBackground(
        inMemTable
        ->EffectState.nextRateLimitWindow
        ->Promise.thenResolve(() => {
          lane.waitsForWindow = false
          state->pumpLane(lane)
        }),
        ~operation="waited for a rate-limit window",
      )
    }
    state->readIfLow(lane)
  }
  state->syncQueue(lane)
}

// Runs whenever a gate can lift: on start, after a commit or a rollback, and
// when an onRollback delivery or an attempt of a removed block ends.
and pump = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.lanes->Map.forEach(lane => state->pumpLane(lane))
  state->wakeDrainWaiters
}

and start = (state: HostState.t, row: row, ~inMemTable: EffectState.effectCacheInMemTable) => {
  row.state = Attempting({isBlockRemoved: false})
  row.lane.attempting = row.lane.attempting + 1
  state->inBackground(state->attempt(row, ~inMemTable), ~operation="sent a delivery")
}

and attempt = async (
  state: HostState.t,
  row: row,
  ~inMemTable: EffectState.effectCacheInMemTable,
) => {
  let {effect, chainId} = row.lane
  switch row.inputJson->S.parseJsonStringOrThrow(effect.input) {
  | exception S.Raised(error) =>
    row.state = Waiting
    row.lane.attempting = row.lane.attempting - 1
    state->failOnInputMismatch(~effect, error)
  | input =>
    let clock = state->HostState.clock
    let loop = state->HostState.deliveries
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
    let attemptedAt = clock.wallTime()
    let firstAttemptedAt = switch row.firstAttemptedAt {
    | Some(at) => at
    | None =>
      row.firstAttemptedAt = Some(attemptedAt)
      attemptedAt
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
      let failingForMs = clock.wallTime() -. firstAttemptedAt
      if isBlockRemoved {
        state->removeRow(row)
        loop.outcomes.failed
        ->Array.push(outcomeWith(~error=Some(error)))
        ->ignore
      } else {
        switch giveUpAfterMs {
        | Some(giveUpAfterMs) if failingForMs >= giveUpAfterMs->Int.toFloat =>
          state->removeRow(row)
          loop.outcomes.givenUp
          ->Array.push(outcomeWith(~error=Some(error)))
          ->ignore
          logger->Logger.warn(
            `Effect "${effect.name}" gave up on a delivery: "retry.giveUpAfter" of ${EffectOptions.formatDuration(
                giveUpAfterMs,
              )} passed since its first attempt. ${givenUpTail}`,
            ~params={"err": exn},
          )
        | _ =>
          loop.outcomes.failed
          ->Array.push(outcomeWith(~error=Some(error)))
          ->ignore
          let waitMs = backoff->LoadLayer.backoffMs(~failures=row.attemptCount)
          row.state = BackingOff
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
    state->inBackground(state->recordOutcomes, ~operation="recorded delivery outcomes")
    state->syncQueue(row.lane)
    if row.isRollbackBoundary || isBlockRemoved {
      state->pump
    } else {
      if state->isSending {
        state->readIfLow(row.lane)
      }
      state->wakeDrainWaiters
    }
  }
}

// A failed row's backoff passed. One a rollback removed meanwhile is gone;
// one held back by a gate or a pause is started by the pump that lifts it.
and retry = (state: HostState.t, row: row) =>
  switch row.state {
  | BackingOff =>
    row.state = Waiting
    if row.isRollbackBoundary {
      state->pump
    } else if row.lane.rows->Set.has(row) {
      state->pumpLane(row.lane)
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
  | Some(_) if lane.rollbacks !== rollbacks || (state->HostState.deliveries).isPaused =>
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
    ->Option.map(effect => {
      let lane = {
        effect,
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
  let {effects, pending} = state->HostState.resumedEffects
  let countByName = Map.make()
  pending->Array.forEach(({effectId, count}) =>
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
      if effect->isDeliveryEffect {
        loop.deliveryEffects->Map.set(effectId, effect)
      }
    )
    switch state->removedEffectsError {
    | Some(message) => state->fail(message)
    | None =>
      let {pending, rollbackBoundaries} = state->HostState.resumedEffects
      // Counts the onRollback deliveries too, which are read apart.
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
          lane.unread = lane.unread - 1
          let rows = loop.boundaries->Map.get(stored.chainId)->Option.getOr([])
          rows->Array.push(lane->rowOf(stored))->ignore
          loop.boundaries->Map.set(stored.chainId, rows)
        })
      )
      loop.state = Running
      state->pump
    }
  }
}

// Each delivery the write saves, with the id storage gave its effect.
let toSave = (state: HostState.t, taken: array<(Delivery.queued, Internal.checkpointId, int)>) =>
  taken->Array.map(((queued, checkpointId, index)): Persistence.delivery => {
    chainId: queued.chainId,
    checkpointId,
    index,
    effectId: switch state->HostState.effectIdOf(queued.effect) {
    | Some(effectId) => effectId
    | None =>
      JsError.throwWithMessage(
        `Internal error: the delivery effect "${queued.effect.name}" was queued without an id.`,
      )
    },
    isRollbackBoundary: queued.isRollbackBoundary,
    input: queued.inputJson,
  })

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
    ~operation="counted pending deliveries",
  )
}

// Holds back every new attempt and read until the rollback's write commits,
// so nothing is sent from a block it removes.
let pause = (state: HostState.t) => {
  let loop = state->HostState.deliveries
  loop.isPaused = true
  loop.isPreparingRollback = true
}

// The rollback's diff is armed for the next write, whose commit resumes
// sending.
let rollbackArmed = (state: HostState.t) =>
  (state->HostState.deliveries).isPreparingRollback = false

// The write committed: the rows of the blocks its rollback removed leave their
// lanes, and its deliveries join theirs.
let onWriteCommitted = (
  state: HostState.t,
  ~saved: array<Persistence.delivery>,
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

  // A rollback prepared while this write was on its way removes rows of its
  // own, so sending waits for the write that carries it.
  if (
    rollback->Option.isSome &&
    !loop.isPreparingRollback &&
    state->HostState.pendingRollback->Option.isNone
  ) {
    loop.isPaused = false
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
  | Running =>
    Promise.make((resolve, _) => {
      loop.drainWaiters->Array.push(resolve)->ignore
      state->wakeDrainWaiters
    })
  }
}
