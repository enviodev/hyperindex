// Runs the events JavaScript was handed: those of the running batch, then of the chunks,
// the items of the batches to come, which Rust hands over once it built them.
//
// The event at its turn goes first. While its run waits, or Rust makes the next batch,
// the events after it run early. Each starts on what the ones before it are about to
// leave, and an event that missed something starts again once that is there: for this, a
// walk goes over the events that started, in order, from the first one not stored.

open HandlerRun

exception HandlerError({message: string, exn: exn, logger: Logger.t})

type chunk = {
  number: int,
  chainId: ChainId.t,
  items: array<Internal.item>,
  events: array<event>,
  // The events before it started early, or needn't.
  mutable next: int,
}

type batch = {
  events: array<event>,
  // The event at its turn.
  mutable head: int,
  mutable next: int,
  resolve: unit => unit,
  reject: exn => unit,
}

type walk = {startedEvents: array<event>, mutable at: int}

type t = {
  runtime: HandlerRuntime.t,
  rows: HandlerRows.t,
  mutable batch: option<batch>,
  // Rust is yet to take what the last batch changed.
  mutable isBatchBeingTaken: bool,
  // In the order they arrived. The chunks of a chain follow each other.
  mutable chunks: array<chunk>,
  handlers: Map.t<unknown, handler>,
  mutable nextPosition: float,
  // How many events past the last stored one start early at most. None while memory has no
  // room for the rows of more.
  mutable eventsAhead: float,
  mutable walk: option<walk>,
  // Early runs and those left behind that have what they waited for.
  mutable readyToGoOn: array<run>,
  // Those that asked for too much before their turn. They go on where the event at its turn
  // is stuck, maybe because of them.
  mutable waitingForTurn: array<run>,
  // How many have what they stopped at. The next walk starts their events again, on what
  // the ones before them leave by then.
  mutable readyToStart: int,
  // How many stopped until they may call effects.
  mutable stoppedAtEffects: int,
  mutable eventsInLastWalk: int,
  // Another walk may find an event to start again.
  mutable hasChangedSinceWalk: bool,
  // The run that goes on now, until no microtask is left that could be its.
  mutable current: Null.t<run>,
  mutable isTickAsked: bool,
  // Nothing to do until something comes.
  mutable isIdle: bool,
  mutable isTurnAsked: bool,
  mutable stepsSinceTurn: int,
  mutable turnedAt: Clock.timeRef,
  // How long the running batch had nothing to do but wait.
  mutable idleSince: Clock.timeRef,
  mutable secondsWaited: float,
  // The event at its turn as the loop last had nothing to do, and since when. The one timer
  // looks whether it still is.
  mutable watchedEvent: Null.t<event>,
  mutable watchedSince: Clock.timeRef,
  mutable stuckTimer: Null.t<Clock.timer>,
  // Storage refused what the run at its turn asked for, which ends the batch whatever the
  // run makes of it.
  mutable readFailure: option<exn>,
}

// Runs never let the event loop turn while there is more to do, and nothing arrives
// meanwhile. It turns after this long.
let maxSecondsWithoutTurn = 0.005
let stepsBetweenClockReads = 16
// An event whose runs keep asking for something new, such as a row by a random id, waits
// for storage as often. So this one of them at its turn counts whatever it waits for.
let maxRunsAtTurn = 2
// An early run that misses something is left behind, which costs less than to go on after a
// wait. An event that misses so often asks for one thing after another: this run goes to its
// end.
let earlyRunsThatStop = 2
// The event at its turn is stuck: what its handler printed is shown, and effects hold up
// nothing any more.
let secondsUntilStuck = 5.
let eventsPassedPerStep = 512
// A walk takes as long as the events it passes. While there is something else to do, one
// of so many has to be ready to start again.
let startedPerReadyEvent = 8
// Early runs start again where something they read changed. Off, the walk only goes on
// with those that had to wait.
let startsStaleRunsAgain = true
// A run that did so and asked for a row nobody had earns its handler this share of the
// time a row takes.
let earnedShare = 0.25
// It doesn't where so many runs before it may still change what it read: it would only
// guess.
let runsToGuessPast = 16
// Early runs of a handler that misses nothing are worth it where so large a share of them
// was stored lately. One event in so many tries, to tell when that changes.
let storedShareWorthRunning = 0.5
let eventsPerTrial = 16
// How much one event counts in that share.
let storedShareWeight = 0.02

let stuckLabel = "handler that is stuck"

let keptPromiseMessage = "The handler waits for a promise that another run of a handler made, and an effect that run called failed. Handlers start for many events before their turn, and the effect is called again only for the event at its turn. So don't keep such a promise outside the handler, for example in a map at the top of the file: keep the value once it is there."

let refusalMessage = "Storage couldn't read what the handler asked for."

let clock = (loop: t) => loop.runtime.params.hostState->HostState.clock
let isStopped = (loop: t) => loop.runtime.params.hostState->HostState.isStopped

let onTick = RunWaits.onMicrotasksOver

// What a handler returns needn't be a promise.
let onOutcome: (
  promise<unit>,
  unit => unit,
  exn => unit,
) => unit = %raw(`(handled, onDone, onFailed) => {
  Promise.resolve(handled).then(onDone, onFailed);
}`)

let handlerOf = (loop: t, subject) => {
  let key = switch subject {
  | Item(Event({eventConfig})) => eventConfig->(Utils.magic: Internal.eventConfig => unknown)
  | Item(Block({handler})) => handler->Obj.magic
  | Item(Transaction({handler})) => handler->Obj.magic
  | Rollback({handler}) => handler->Obj.magic
  }
  switch loop.handlers->Map.get(key) {
  | Some(handler) => handler
  | None =>
    let handler = {
      stat: switch subject {
      | Item(Event({eventConfig})) =>
        Some(loop.runtime.params.hostState->HostState.handlerStatFor(eventConfig))
      | Item(Block(_) | Transaction(_)) | Rollback(_) => None
      },
      eventsSinceMiss: 0,
      storedShare: 0.5,
      rerunSeconds: 0.,
    }
    loop.handlers->Map.set(key, handler)
    handler
  }
}

let makeEvent = (loop: t, subject): event => {
  let position = loop.nextPosition
  loop.nextPosition = position +. 1.
  {
    subject,
    chainId: switch subject {
    | Item(item) => item->Internal.getItemChainId
    | Rollback({chainId}) => chainId
    },
    block: switch subject {
    | Item(item) => Block(item->Internal.getItemBlockNumber)
    | Rollback(_) => RollbackDiff
    },
    handler: loop->handlerOf(subject),
    position,
    run: Null.null,
    runs: 0,
    earlyRuns: 0,
    runsAtTurn: 0,
    calledBy: Null.null,
    failedCalls: Null.null,
    unanswered: Null.null,
    isStuck: false,
    linesPrinted: 0,
  }
}

// The events the items have handlers for.
let eventsOf = (loop: t, items) => {
  let events = []
  items->Array.forEach(item =>
    if item->HandlerRuntime.hasHandler {
      events->Array.push(loop->makeEvent(Item(item)))->ignore
    }
  )
  events
}

// --- What becomes of a run. ---

let goOnLater = (loop: t, run) => loop.readyToGoOn->Array.push(run)->ignore

// What the loop kept of the run for its event to be stored.
let clearRecord = (run: run) => {
  run.reads = Null.null
  run.answerReads = Null.null
  run.lines = Null.null
  run.onStored = Null.null
  run.usedOutputs = Null.null
}

// Another run takes its place, or its event isn't to be handled. What of it still goes on
// changes nothing.
let drop = (loop: t, event) =>
  switch event.run->Null.toOption {
  | None => ()
  | Some(run) =>
    switch run.status {
    | Stopped(UntilItMayCallEffects) => loop.stoppedAtEffects = loop.stoppedAtEffects - 1
    | _ => ()
    }
    run.status = Dropped
    loop.rows->RunWaits.leaveBehind(run)
    event.run = Null.null
    if run->RunWaits.isReadyToGoOn {
      loop->goOnLater(run)
    }
    run->HandlerRows.takeBackWrites
    run->clearRecord
  }

let store = (loop: t, run: run) => {
  let {event} = run
  run.status = Stored
  event.run = Null.null
  loop.rows.lastStored = Math.max(loop.rows.lastStored, event.position)
  loop.rows->HandlerRows.store(run)
  run.lines->forEach(line => line())
  run.onStored->forEach(apply => apply())
  run.usedOutputs->forEach(InMemoryStore.storeEffectOutput)
  event.handler.stat->Option.forEach(HostState.countHandled)
  if run.writes !== Null.null {
    // Of the answers to filters the walk knows only from here on.
    loop.hasChangedSinceWalk = true
  }
  run.writes = Null.null
  run.created = Null.null
  run->clearRecord
  event.unanswered = Null.null
}

let eventError = (loop: t, {subject}: event, exn) => {
  let {hostState} = loop.runtime.params
  switch subject {
  | Item(item) =>
    let kind = switch item {
    | Block(_) => "block"
    | Event(_) => "event"
    | Transaction({name}) => `"${name}" transaction`
    }
    HandlerError({
      message: `Unexpected error in the ${kind} handler. Please handle the error to keep the indexer running smoothly.`,
      exn,
      logger: hostState->HostState.loggerForItem(item),
    })
  | Rollback({chainId}) =>
    HandlerError({
      message: `Unexpected error in the onRollback handler for chain ${chainId->ChainId.toString}. Please handle the error to keep the indexer running smoothly.`,
      exn,
      logger: (hostState->HostState.getChain(~chainId)).logger,
    })
  }
}

// --- The loop. ---

type next = Next(event) | TooFar | NoneLeft

// Not worth an early run: its handler lately had all at hand, and early runs of it were of
// no use after.
let isSkipped = (loop: t, {handler, position}: event) =>
  !(handler->mayMiss) &&
  (loop.runtime.params.readsIsPreload ||
  (handler.storedShare < storedShareWorthRunning &&
    mod(position->Float.toInt, eventsPerTrial) !== 0))

let eventAtTurn = (loop: t) =>
  switch loop.batch {
  | Some({events, head}) => events->Array.get(head)
  | None => None
  }

// An onRollback handler hears of the rollback before any other handler starts.
let isReportingRollback = (loop: t) =>
  loop.runtime.params.hostState->HostState.hasRollbackToReport ||
    switch loop->eventAtTurn {
    | Some({subject: Rollback(_)}) => true
    | Some({subject: Item(_)}) | None => false
    }

// The next event to start early for the first time.
let findNext = (loop: t) => {
  let {lastStored} = loop.rows
  let found = ref(NoneLeft)
  let look = (events: array<event>, ~from) => {
    let at = ref(from)
    while found.contents === NoneLeft && at.contents < events->Array.length {
      let event = events->Array.getUnsafe(at.contents)
      if event.position -. lastStored > loop.eventsAhead {
        found := TooFar
      } else {
        if event.run === Null.null && !(loop->isSkipped(event)) {
          found := Next(event)
        }
        at := at.contents + 1
      }
    }
    at.contents
  }
  switch loop.batch {
  | Some(batch) => batch.next = batch.events->look(~from=Math.Int.max(batch.next, batch.head + 1))
  | None => ()
  }
  loop.chunks->Array.forEach(chunk =>
    if found.contents === NoneLeft {
      chunk.next = chunk.events->look(~from=chunk.next)
    }
  )
  found.contents
}

let nextToStart = (loop: t) => loop->isReportingRollback ? NoneLeft : loop->findNext

let mayStartAgain = (loop: t, handler) =>
  startsStaleRunsAgain && handler.rerunSeconds > 0. && !loop.runtime.params.readsIsPreload

let mayStartAnyAgain = (loop: t) => {
  let mayStart = ref(false)
  loop.handlers->Map.forEach(handler =>
    if loop->mayStartAgain(handler) {
      mayStart := true
    }
  )
  mayStart.contents
}

// The events not stored that have a run.
let startedEvents = (loop: t) => {
  let startedEvents = []
  let addStarted = (events, ~from, ~to) =>
    for at in from to to - 1 {
      let event = events->Array.getUnsafe(at)
      if event.run !== Null.null {
        startedEvents->Array.push(event)->ignore
      }
    }
  switch loop.batch {
  | Some({events, head}) => events->addStarted(~from=head, ~to=events->Array.length)
  | None => ()
  }
  loop.chunks->Array.forEach(({events, next}) => events->addStarted(~from=0, ~to=next))
  startedEvents
}

let startWalk = (loop: t) => {
  let startedEvents = loop->startedEvents
  loop.walk = Some({startedEvents, at: 0})
  loop.rows.walkNumber = loop.rows.walkNumber + 1
  loop.readyToStart = 0
  loop.eventsInLastWalk = startedEvents->Array.length
  loop.hasChangedSinceWalk = false
}

type progress =
  // A run goes on, and the loop once it did.
  | RunGoesOn
  // An event was stored. The next one may have its turn.
  | EventStored
  | Blocked
  // The batch is over, or there is none.
  | NoEvent

type verdict =
  // What the event's run leaves is right.
  | Store(run)
  | NotYet(progress)

let runsAheadNow = (loop: t, next): Runtime.runsAhead =>
  switch (next, loop.batch) {
  | (Next(_), _) => GoOn
  | (NoneLeft, _) => AreOver
  // Memory has no room for the rows of any, however near.
  | (TooFar, _) if loop.eventsAhead === 0. => AreOver
  | (TooFar, _) =>
    switch loop->eventAtTurn {
    | Some({run}) =>
      switch run->Null.toOption {
      | Some({missingRows: 0}) => WaitWithTheFront
      | _ => AreFarEnough
      }
    | None => AreFarEnough
    }
  }

let stopWatching = (loop: t) => {
  loop.watchedEvent = Null.null
  switch loop.stuckTimer->Null.toOption {
  | Some(timer) =>
    (loop->clock).clearTimeout(timer)
    loop.stuckTimer = Null.null
  | None => ()
  }
}

// The event at its turn has nothing to do but wait, maybe for good. Calls `onStuck` with it
// once that took long.
let rec watchForStuck = (loop: t, ~onStuck) =>
  switch loop->eventAtTurn {
  | Some({isStuck: false} as event) =>
    let now = loop->clock->Clock.readTimeRef
    if loop.watchedEvent !== event->Null.make {
      loop.watchedEvent = event->Null.make
      loop.watchedSince = now
    }
    if loop.stuckTimer === Null.null {
      let secondsLeft = secondsUntilStuck -. Clock.secondsBetween(~from=loop.watchedSince, ~to=now)
      loop.stuckTimer =
        (loop->clock).setTimeout(
          ~label=stuckLabel,
          () => {
            loop.stuckTimer = Null.null
            if loop->eventAtTurn === Some(event) {
              onStuck(event)
            } else {
              loop->watchForStuck(~onStuck)
            }
          },
          Math.max(secondsLeft *. 1000., 1.)->Math.round->Float.toInt,
        )->Null.make
    }
  | _ => ()
  }

// The time the run took until it was over or left behind.
let recordSeconds = (loop: t, {event, isAtTurn, startedAt} as run: run) =>
  switch event.handler.stat {
  | Some(stat) =>
    let to = loop->clock->Clock.readTimeRef
    if isAtTurn && !(run->isNeverStored) {
      stat->HostState.recordHandlerDuration(~duration=Clock.secondsBetween(~from=startedAt, ~to))
    } else {
      stat->HostState.recordPreload(~from=startedAt, ~to)
    }
  | None => ()
  }

let stop = (loop: t, run, until) => {
  loop->recordSeconds(run)
  loop.rows->RunWaits.stop(run, until)
}

// Whether a run of the event waits for something that isn't of `context`.
let isHeldUpFromOutside = ({run}: event) =>
  switch run->Null.toOption {
  | Some({status: Running} as run) => !(run->RunWaits.isHeldUp)
  | _ => false
  }

// Runs left behind go on, now and from here on: others may wait for what they keep outside
// the handler.
let answerRunsLeftBehind = (loop: t) => {
  let {rows} = loop
  let {unansweredEvents} = rows
  rows.answersRunsLeftBehind = true
  rows.unansweredEvents = []
  unansweredEvents->Array.forEach(event => rows->RunWaits.answerUnanswered(event))
  loop->startedEvents->Array.forEach(event => rows->RunWaits.answerUnanswered(event))
}

// With nothing to do, every run got as far as it can. What one waits for that isn't of
// `context` may be of a run left behind.
let answerWhoeverIsNeeded = (loop: t) => {
  let isEventAtTurnHeldUp = switch loop->eventAtTurn {
  | Some(event) => event->isHeldUpFromOutside
  | None => false
  }
  if (
    loop.rows.answersRunsLeftBehind
      ? isEventAtTurnHeldUp && loop.rows.unansweredEvents->Utils.Array.notEmpty
      : loop->startedEvents->Array.some(isHeldUpFromOutside)
  ) {
    loop->answerRunsLeftBehind
  }
  if isEventAtTurnHeldUp {
    loop.rows->RunWaits.makeWithheldCalls
  }
}

let rec wake = (loop: t) =>
  if loop.isIdle && !loop.isTurnAsked {
    loop.isIdle = false
    loop.isTurnAsked = true
    switch loop.batch {
    | Some(_) =>
      loop.secondsWaited = loop.secondsWaited +. loop->clock->Clock.secondsSince(loop.idleSince)
    | None => ()
    }
    onTick(() => RunScope.outside(() => loop->turn))
  }

and turn = (loop: t) => {
  loop.isTurnAsked = false
  loop.stepsSinceTurn = 0
  loop.turnedAt = loop->clock->Clock.readTimeRef
  if loop.current === Null.null {
    loop->step
  }
}

// The loop goes on once no microtask of the run is left, or as soon as it is over.
and awaitBurst = (loop: t, run) => {
  loop.current = run->Null.make
  if !loop.isTickAsked {
    loop.isTickAsked = true
    // By way of a microtask: a tick asked for in a tick comes before the microtasks do.
    RunWaits.resolved
    ->Promise.thenResolve(() =>
      onTick(() => {
        loop.isTickAsked = false
        if loop.current !== Null.null {
          loop->step
        }
      })
    )
    ->ignore
  }
}

// The run asked for all it can without an answer.
and endBurst = (loop: t, run: run) => {
  run.isBurstWatched = false
  if run.isRerun {
    let {handler} = run.event
    run.isRerun = false
    if run.hasAskedAnew {
      handler.rerunSeconds = loop.rows.bringSeconds *. earnedShare
    } else if !run.isAtTurn {
      handler.rerunSeconds = handler.rerunSeconds -. loop->clock->Clock.secondsSince(run.startedAt)
    }
  }
  switch run.status {
  | Stopping(until) =>
    loop->stop(run, until)
    switch until {
    | UntilItMayCallEffects => loop.stoppedAtEffects = loop.stoppedAtEffects + 1
    | UntilAnswersCome if run.missing === 0 => loop->answersCame(run)
    | UntilAnswersCome | UntilNextWalk | UntilItsTurn => ()
    }
  | Running | Stopped(_) | Done | Failed(_) | Stored | Dropped =>
    if run->RunWaits.isReadyToGoOn {
      loop->answersCame(run)
    }
  }
  if run.isAtTurn {
    loop.rows->HandlerRows.readAtTurn
  }
}

// All the run waited for is there.
and answersCame = (loop: t, run: run) => {
  switch run.status {
  | Stopped((UntilAnswersCome | UntilItMayCallEffects) as until) if !run.isAtTurn =>
    if until === UntilItMayCallEffects {
      loop.stoppedAtEffects = loop.stoppedAtEffects - 1
    }
    run.status = Stopped(UntilNextWalk)
    loop.readyToStart = loop.readyToStart + 1
  | _ => ()
  }

  // That of the event at its turn goes on before all others.
  if run->RunWaits.isReadyToGoOn && !(run.isAtTurn && run->isGoingOn) {
    if run->RunWaits.waitsForItsTurn {
      loop.waitingForTurn =
        loop.waitingForTurn->Array.filter(({status}) => status === Running)->Array.concat([run])
    } else {
      loop->goOnLater(run)
    }
  }
  loop->wake
}

// The run finds out nothing more, so its event starts again at its turn.
and stopUntilItsTurn = (loop: t, run: run) => {
  switch run.status {
  | Running | Stopping(_) => loop->stop(run, UntilItsTurn)
  | Stopped(UntilItMayCallEffects) =>
    loop.stoppedAtEffects = loop.stoppedAtEffects - 1
    run.status = Stopped(UntilItsTurn)
  | Stopped(_) => run.status = Stopped(UntilItsTurn)
  | Done | Failed(_) | Stored | Dropped => ()
  }
  loop->wake
}

and end = (loop: t, run: run, status) => {
  let isAborted = switch status {
  | Failed(exn) => exn->PreloadAbort.is
  | _ => false
  }
  switch run.status {
  | Running =>
    // It came by a promise of another run.
    if isAborted {
      run->neverStore
    }
    run.status = isAborted && !(run->isNeverStored)
      ? Failed(Utils.Error.make(keptPromiseMessage))
      : status
    run->RunWaits.goOnWithoutEffects
    loop.hasChangedSinceWalk = true
    loop->recordSeconds(run)
  // Its other branches may still ask for something.
  | Stopping(_) | Stopped(_) | Done | Failed(_) | Stored | Dropped => ()
  }
  let isStopping = switch run.status {
  | Stopping(_) => true
  | _ => false
  }
  if loop.current->Null.toOption === Some(run) && !isStopping {
    loop->step
  } else {
    loop->wake
  }
}

and start = (loop: t, event: event, ~isAtTurn, ~isRerun=false) => {
  let {runtime} = loop
  let {params} = runtime
  event.runs = event.runs + 1
  if event.runs === 1 {
    // Another run finds at hand what this one missed.
    event.handler.eventsSinceMiss = event.handler.eventsSinceMiss + 1
  }
  if isAtTurn {
    event.runsAtTurn = event.runsAtTurn + 1
  } else {
    event.earlyRuns = event.earlyRuns + 1
  }
  let run = {
    event,
    hostState: params.hostState,
    isAtTurn,
    // What handlers that read isPreload leave outside is right only at the event's turn. So
    // early runs of such an indexer are for what they find out, and one goes to its end.
    stopsAtMisses: !isAtTurn && !params.readsIsPreload && event.earlyRuns <= earlyRunsThatStop,
    status: Running,
    hasMissed: false,
    isAborted: false,
    asksWithoutWait: 0,
    storing: if !isAtTurn {
      params.readsIsPreload ? Never : IfItWaitsForNothing
    } else if event.runsAtTurn < maxRunsAtTurn {
      IfItWaitsForNothing
    } else {
      WhateverItWaitsFor
    },
    isPreload: None,
    isRerun,
    hasAskedAnew: false,
    missing: 0,
    missingRows: 0,
    waits: Null.null,
    round: 0,
    isRoundOpen: false,
    holdsForEffects: !event.isStuck,
    isBurstWatched: false,
    reads: Null.null,
    answerReads: Null.null,
    writes: Null.null,
    created: Null.null,
    usedOutputs: Null.null,
    lines: Null.null,
    onStored: Null.null,
    linesMade: 0,
    startedAt: loop->clock->Clock.readTimeRef,
  }
  event.run = run->Null.make

  // Before the handler starts, which may miss something at once.
  loop.current = event.run
  loop.rows.runInWalk = isAtTurn ? Null.null : event.run
  switch RunScope.enter(Handler(run), HandlerRuntime.invoke, runtime, event.subject) {
  | handled =>
    handled->onOutcome(
      () => loop->end(run, Done),
      exn => loop->end(run, Failed(exn->Utils.prettifyExn)),
    )
  | exception exn =>
    RunWaits.resolved
    ->Promise.thenResolve(() => loop->end(run, Failed(exn->Utils.prettifyExn)))
    ->ignore
  }
  loop->awaitBurst(run)
}

and startAgain = (loop: t, event, ~isAtTurn, ~isRerun=false) => {
  loop->drop(event)
  loop->start(event, ~isAtTurn, ~isRerun)
}

and goOnWith = (loop: t, run) => {
  loop.rows->RunWaits.answerRound(run)
  loop->awaitBurst(run)
}

and failBatch = (loop: t, batch, exn) => {
  // The lines of the event at its turn may tell what led to it.
  switch loop->eventAtTurn {
  | Some({run}) =>
    switch run->Null.toOption {
    | Some({isAtTurn: true} as run) => run->printHeldLines
    | _ => ()
    }
  | None => ()
  }
  loop.batch = None
  loop->stopWatching
  batch.reject(exn)
}

// Stores the event at its turn, or has it run.
and handleBatch = (loop: t) =>
  switch loop.batch {
  | None => NoEvent
  | Some({events, head} as batch) if head === events->Array.length =>
    loop.batch = None
    loop->stopWatching
    loop.isBatchBeingTaken = true
    batch.resolve()
    NoEvent
  | Some({events, head} as batch) =>
    let event = events->Array.getUnsafe(head)
    switch (loop->handle(batch, event), event.subject) {
    | (Store(run), _) =>
      loop->store(run)
      batch.head = head + 1
      EventStored
    // Handlers of onRollback only read, so those of other chains don't wait for this one.
    | (NotYet(Blocked), Rollback({chainId})) =>
      let chainsBefore = Set.fromArray([chainId])
      let isRunGoingOn = events->Array.some(event =>
        switch event {
        | {subject: Rollback({chainId}), position}
          if position > loop.rows.lastStored && !(chainsBefore->Set.has(chainId)) =>
          chainsBefore->Set.add(chainId)
          switch loop->handle(batch, event) {
          | NotYet(RunGoesOn) => true
          | _ => false
          }
        | _ => false
        }
      )
      isRunGoingOn ? RunGoesOn : Blocked
    | (NotYet(progress), _) => progress
    }
  }

and goOnOnceReady = (loop: t, run: run) =>
  if run->RunWaits.isReadyToGoOn {
    loop->goOnWith(run)
    NotYet(RunGoesOn)
  } else {
    NotYet(Blocked)
  }

and startAtTurn = (loop: t, event, ~isRerun=false) => {
  loop->startAgain(event, ~isAtTurn=true, ~isRerun)
  NotYet(RunGoesOn)
}

// The event has its turn.
and handle = (loop: t, batch, event) =>
  switch (event.run->Null.toOption, loop.readFailure) {
  | (None, _) => loop->startAtTurn(event)
  | (Some({isAtTurn: true, status: Done | Failed(_) | Stopped(_)}), Some(exn)) =>
    loop->failBatch(batch, exn)
    NotYet(NoEvent)
  | (Some({isAtTurn: true} as run), _) =>
    switch run.status {
    | Running | Stopping(_) => loop->goOnOnceReady(run)
    | Done if run->isNeverStored => loop->startAtTurn(event)
    // Rows it left unawaited, which it may yet create.
    | Done if run->RunWaits.isHeldUp => loop->goOnOnceReady(run)
    | Done => Store(run)
    | Failed(exn) if !(run->isNeverStored) =>
      loop->failBatch(batch, loop->eventError(event, exn))
      NotYet(NoEvent)
    | Failed(_) | Stopped(_) | Stored | Dropped => loop->startAtTurn(event)
    }
  // A handler that tells preload runs apart may count on one being over.
  | (Some({status: Running, isPreload: Some(true)} as run), _) => loop->goOnOnceReady(run)
  | (Some(run), _) =>
    let isUnchanged = loop.rows->HandlerRows.isUnchanged(run, ~at=AtTurn)
    let isStored = isUnchanged && !(run->isNeverStored) && !loop.runtime.params.readsIsPreload
    switch run.status {
    | Running if isUnchanged && !(run->isNeverStored) => NotYet(Blocked)
    // A run at its turn would wait for the same rows, though maybe not for the same effects.
    | Running | Stopping(UntilAnswersCome) | Stopped(UntilAnswersCome)
      if isUnchanged && !event.isStuck && run.missingRows > 0 && run.missing === run.missingRows =>
      NotYet(Blocked)
    | Done =>
      let {handler} = event
      handler.storedShare =
        handler.storedShare +. ((isStored ? 1. : 0.) -. handler.storedShare) *. storedShareWeight
      isStored ? Store(run) : loop->startAtTurn(event, ~isRerun=!isUnchanged)
    | Running | Stopping(_) | Stopped(_) | Failed(_) | Stored | Dropped =>
      loop->startAtTurn(event, ~isRerun=!isUnchanged)
    }
  }

// Goes on with the walk until a run does, or for so many events. Returns whether one does.
and walkOn = (loop: t, walk) => {
  let {startedEvents} = walk
  let until = Math.Int.min(startedEvents->Array.length, walk.at + eventsPassedPerStep)
  let isRunGoingOn = ref(false)
  while !isRunGoingOn.contents && walk.at < until {
    let event = startedEvents->Array.getUnsafe(walk.at)
    walk.at = walk.at + 1
    switch event.run->Null.toOption {
    | Some(run) => isRunGoingOn := loop->walkTo(event, run)
    | None => ()
    }
  }
  if walk.at === startedEvents->Array.length {
    loop.walk = None
  }
  isRunGoingOn.contents
}

// Starts the event again if that is of use, or passes it. Returns whether it started.
and walkTo = (loop: t, event, run) => {
  let {rows} = loop
  let startEarly = (~isRerun=false) => {
    loop->startAgain(event, ~isAtTurn=false, ~isRerun)
    true
  }
  let mayBeStale = !run.isAtTurn && loop->mayStartAgain(event.handler)
  if mayBeStale && !(rows->HandlerRows.isUnchanged(run, ~at=InWalk)) {
    if rows->HandlerRows.mayReadsChange(run, ~runs=runsToGuessPast) {
      rows->HandlerRows.noteMayChange(run, ~runs=runsToGuessPast)
      rows->HandlerRows.leaveWrites(run)
      false
    } else {
      event.earlyRuns = 0
      startEarly(
        ~isRerun=switch run.status {
        | Stopped(UntilNextWalk) => false
        | _ => true
        },
      )
    }
  } else {
    switch run.status {
    | Stopped(UntilNextWalk) => startEarly()
    | Stopped(UntilItMayCallEffects)
      if !(rows->HandlerRows.mayReadsChange(run, ~runs=1)) &&
      (mayBeStale || rows->HandlerRows.isUnchanged(run, ~at=InWalk)) =>
      startEarly()
    | _ =>
      loop->pass(run)
      false
    }
  }
}

// The events after it see what it wrote.
and pass = (loop: t, run) => {
  if loop.rows.hasCalledEffects || loop->mayStartAgain(run.event.handler) {
    loop.rows->HandlerRows.noteMayChange(run, ~runs=1)
  }
  loop.rows->HandlerRows.leaveWrites(run)
}

and step = (loop: t) =>
  try loop->runUntilBusy catch {
  | exn =>
    switch loop.batch {
    | Some(batch) => loop->failBatch(batch, exn)
    | None =>
      let {hostState} = loop.runtime.params
      hostState->HostState.errorExit(
        exn->ErrorHandling.make(
          ~logger=hostState->HostState.logger,
          ~msg=HostState.unexpectedErrorMsg,
        ),
      )
    }
  }

// One thing after another, until a run goes on or there is nothing to do.
and runUntilBusy = (loop: t) => {
  // A run may take as long as many other steps.
  let isClockRead = ref(loop.current !== Null.null)
  switch loop.current->Null.toOption {
  | Some(run) =>
    loop.current = Null.null
    loop->endBurst(run)
    if loop.rows.runInWalk->Null.toOption === Some(run) {
      loop.rows.runInWalk = Null.null
      if run.status !== Dropped && run.status !== Stored {
        loop->pass(run)
      }
    }
  | None => ()
  }
  let isOver = ref(loop.isBatchBeingTaken)
  while !isOver.contents {
    loop.stepsSinceTurn = loop.stepsSinceTurn + 1
    if loop->isStopped {
      loop.batch->Option.forEach(batch => loop->failBatch(batch, HostState.stoppedWhileReading()))
      isOver := true
    } else if (
      (isClockRead.contents || mod(loop.stepsSinceTurn, stepsBetweenClockReads) === 0) &&
        Clock.secondsBetween(~from=loop.turnedAt, ~to=loop->clock->Clock.readTimeRef) >=
        maxSecondsWithoutTurn
    ) {
      loop.rows->HandlerRows.handOver(~runsAhead=GoOn)
      if !loop.isTurnAsked {
        loop.isTurnAsked = true
        NodeJs.setImmediate(() => loop->turn)
      }
      isOver := true
    } else {
      switch loop->handleBatch {
      | RunGoesOn => isOver := true
      | NoEvent if loop.isBatchBeingTaken => isOver := true
      | EventStored => ()
      | NoEvent | Blocked => isOver := loop->runEarly
      }
    }
    isClockRead := false
  }
}

// Whether a run goes on, or there is nothing to do.
and runEarly = (loop: t) =>
  switch (loop.readyToGoOn->Array.shift, loop.walk) {
  | (Some(run), _) if run->RunWaits.isReadyToGoOn =>
    loop->goOnWith(run)
    true
  | (Some(_), _) => false
  | (None, Some(walk)) => loop->walkOn(walk)
  | (None, None) if loop.readyToStart * startedPerReadyEvent > loop.eventsInLastWalk =>
    loop->startWalk
    false
  | (None, None) =>
    switch loop->nextToStart {
    | Next(event) =>
      loop->start(event, ~isAtTurn=false)
      true
    | TooFar | NoneLeft
      if loop.readyToStart > 0 ||
        (loop.hasChangedSinceWalk && (loop.stoppedAtEffects > 0 || loop->mayStartAnyAgain)) =>
      loop->startWalk
      false
    | (TooFar | NoneLeft) as next =>
      loop->answerWhoeverIsNeeded
      loop.isIdle = true
      loop.idleSince = loop->clock->Clock.readTimeRef
      loop->watchForStuck(~onStuck=event => loop->goOnWhereStuck(event))
      loop.rows->HandlerRows.handOver(~runsAhead=loop->runsAheadNow(next))
      true
    }
  }

and goOnWhereStuck = (loop: t, event) => {
  event.isStuck = true
  loop->answerRunsLeftBehind
  loop.rows->RunWaits.makeWithheldCalls
  let {waitingForTurn} = loop
  loop.waitingForTurn = []
  waitingForTurn->Array.forEach(run => loop->goOnLater(run))
  switch event.run->Null.toOption {
  // Another run starts in the place of one that is for nothing but what it finds out.
  | Some(run) if run.isAtTurn || !(run->isNeverStored) || run.isPreload === Some(true) =>
    run->printHeldLines
    run->RunWaits.goOnWithoutEffects
  | _ => ()
  }
  loop->wake
}

let make = (runtime: HandlerRuntime.t): t => {
  let {rows} = runtime.params
  let clock = runtime.params.hostState->HostState.clock
  let now = clock->Clock.readTimeRef
  let loop = {
    runtime,
    rows,
    batch: None,
    isBatchBeingTaken: false,
    chunks: [],
    handlers: Map.make(),
    nextPosition: 1.,
    eventsAhead: 5_000.,
    walk: None,
    readyToGoOn: [],
    waitingForTurn: [],
    readyToStart: 0,
    eventsInLastWalk: 0,
    stoppedAtEffects: 0,
    hasChangedSinceWalk: false,
    current: Null.null,
    isTickAsked: false,
    isIdle: true,
    isTurnAsked: false,
    stepsSinceTurn: 0,
    turnedAt: now,
    idleSince: now,
    secondsWaited: 0.,
    watchedEvent: Null.null,
    watchedSince: now,
    stuckTimer: Null.null,
    readFailure: None,
  }
  rows.listener = {
    completed: run => loop->answersCame(run),
    refused: (run, isRefused) => {
      loop->stopUntilItsTurn(run)
      run.missing = run.missing - 1
      run.missingRows = run.missingRows - 1
      run->RunWaits.failReads(Utils.Error.make(refusalMessage), ~isRefused)
      if run->RunWaits.isReadyToGoOn {
        loop->goOnLater(run)
      }
    },
    effectFailed: run => {
      run.isAborted = true
      loop->stopUntilItsTurn(run)
    },
    readAtTurnFailed: exn => {
      loop.readFailure = Some(exn)
      switch loop->eventAtTurn {
      | Some({run}) =>
        switch run->Null.toOption {
        | Some({isAtTurn: true} as run) =>
          run->RunWaits.failAllReads(
            switch exn {
            | Persistence.StorageError({reason}) => reason
            | exn => exn
            }->Utils.prettifyExn,
          )
        | _ => ()
        }
      | None => ()
      }
      loop->wake
    },
    arrived: () => loop->wake,
    burstStarted: run =>
      if loop.current->Null.toOption !== Some(run) {
        // It goes on by itself, after a wait of its own. So it may have given up on an effect,
        // as `Promise.race` does.
        run->RunWaits.stopWaitingForEffects
        onTick(() =>
          RunScope.outside(() => {
            loop->endBurst(run)
            loop->wake
          })
        )
      },
  }
  loop
}

// Handles the events in order, each on what the ones before it left. Returns the seconds
// in which there was nothing to do but wait.
let runBatch = (loop: t, events) => {
  loop.secondsWaited = 0.
  loop.idleSince = loop->clock->Clock.readTimeRef
  Promise.make((resolve, reject) => {
    loop.batch = Some({
      events,
      head: 0,
      next: 0,
      resolve: () => resolve(loop.secondsWaited),
      reject,
    })
    loop->wake
  })
}

// Rust has what the batch changed.
let afterBatch = (loop: t, ~lastBatch, ~changedBytes) => {
  loop.rows->HandlerRows.afterBatch(~lastBatch, ~changedBytes)
  loop.isBatchBeingTaken = false
  loop.isIdle = true
  loop->wake
}

let setEventsAhead = (loop: t, events) => {
  loop.eventsAhead = events
  loop->wake
}

// --- The items of batches to come. ---

let dropWhere = (loop: t, isDropped: chunk => bool) =>
  loop.chunks =
    loop.chunks->Array.filter(chunk =>
      if chunk->isDropped {
        chunk.events->Array.forEach(event => {
          loop->drop(event)
          if event.unanswered !== Null.null {
            loop.rows.unansweredEvents->Array.push(event)->ignore
          }
        })
        false
      } else {
        true
      }
    )

// Every item handed over may be of blocks a rollback took back.
let dropChunks = (loop: t) => {
  loop->dropWhere(_ => true)
  loop.walk = None
  loop.rows.runInWalk = Null.null
  loop.rows->HandlerRows.startRollback
}

// `context.chain` has changed, which what ran early may have read.
let startAgainAll = (loop: t) => {
  loop.chunks->Array.forEach(chunk => {
    chunk.events->Array.forEach(event => loop->drop(event))
    chunk.next = 0
  })
  loop.walk = None
}

// The items of a batch of the chain to come, after those of the chunk `follows`
// names: what JavaScript was handed after that one is not to be run any more, nor
// is any of the chain where it names none.
let receiveChunk = (loop: t, ~chainId, ~number, ~follows, items) => {
  let {chunks} = loop
  let last =
    follows->Option.flatMap(follows =>
      chunks->Array.findIndexOpt(chunk => chunk.chainId === chainId && chunk.number === follows)
    )
  loop->dropWhere(chunk =>
    chunk.chainId === chainId &&
      switch last {
      | Some(last) => chunks->Array.indexOf(chunk) > last
      | None => true
      }
  )
  loop.chunks->Array.push({number, chainId, items, events: loop->eventsOf(items), next: 0})->ignore
  loop->wake
}

// The chunk the chain's batch names. Those before it are not to be run.
let takeChunk = (loop: t, ~chainId, ~number) => {
  let {chunks} = loop
  switch chunks->Array.findIndexOpt(chunk => chunk.chainId === chainId && chunk.number === number) {
  | Some(at) =>
    let chunk = chunks->Array.getUnsafe(at)
    loop->dropWhere(other => other.chainId === chainId && chunks->Array.indexOf(other) < at)
    loop.chunks = loop.chunks->Array.filter(other => other !== chunk)
    chunk
  | None =>
    JsError.throwWithMessage(
      `Internal error: a batch of chain ${chainId->ChainId.toString} names chunk ${number->Int.toString} of its items, which JavaScript doesn't hold.`,
    )
  }
}

// The chain's batch comes with items of its own.
let dropChunksOf = (loop: t, ~chainId) => loop->dropWhere(chunk => chunk.chainId === chainId)
