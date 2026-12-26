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

type walk = {passed: array<event>, mutable at: int}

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
  // Early runs that have what they waited for, and go on.
  mutable readyToGoOn: array<run>,
  // How many have what they stopped at. The next walk starts their events again, on what
  // the ones before them leave by then.
  mutable readyToStart: int,
  // Runs that are to call an effect only once it is settled what they read.
  mutable withheldCalls: int,
  // How many events the last walk passed.
  mutable startedEvents: int,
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
let runsAtTurn = 2
// An early run that misses something ends, which costs less than to go on after a wait. An
// event that misses so often asks for one thing after another: this run goes to its end.
let earlyRunsThatStop = 2
// The event at its turn is stuck: what its handler printed is shown, and effects hold up
// nothing any more.
let millisUntilStuck = 5_000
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

let stuckLabel = "handler that is stuck"

let keptPromiseMessage = "The handler waits for a promise that another run of a handler made with `context`, and that run is over. Handlers start for many events before their turn, so don't keep such a promise outside the handler, for example in a map at the top of the file: keep the value once it is there, or put what is slow in an effect."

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
    isStuck: false,
    printedLines: 0,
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

let clearStuckTimer = (loop: t, run: run) =>
  switch run.stuckTimer->Null.toOption {
  | Some(timer) =>
    (loop->clock).clearTimeout(timer)
    run.stuckTimer = Null.null
  | None => ()
  }

// Another run takes its place, or its event isn't to be handled. What of it still goes on
// changes nothing. It gets the outputs of the effects it called, for the calls it left
// unawaited to end as they would.
let drop = (loop: t, event) =>
  switch event.run->Null.toOption {
  | None => ()
  | Some(run) =>
    event.run = Null.null
    if run.isCallWithheld && run.status === StoppedAtMiss {
      loop.withheldCalls = loop.withheldCalls - 1
    }
    loop->clearStuckTimer(run)
    run.status = Dropped
    run->RunWaits.rejectWaits(~but=({what}) =>
      switch what {
      | OutputOf(_) => true
      | RowOf(_) | RowsOf(_) => false
      }
    )
    run.reads = Null.null
    run.answerReads = Null.null
    run.lines = Null.null
    run.onStored = Null.null
    run.usedOutputs = Null.null
  }

let store = (loop: t, run: run) => {
  let {event} = run
  loop->clearStuckTimer(run)
  run.status = Stored
  event.run = Null.null
  loop.rows.front = Math.max(loop.rows.front, event.position)
  loop.rows->HandlerRows.store(run)
  run.lines->forEach(line => line())
  run.onStored->forEach(apply => apply())
  run.usedOutputs->forEach(InMemoryStore.storeEffectOutput)
  event.handler.stat->Option.forEach(HostState.countHandled)
  run.reads = Null.null
  run.answerReads = Null.null
  run.writes = Null.null
  run.lines = Null.null
  run.onStored = Null.null
  run.usedOutputs = Null.null
  loop.hasChangedSinceWalk = true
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
// no use after, but for one event in 16 to tell when that changes.
let isSkipped = (loop: t, {handler, position}: event) =>
  !(handler->mayMiss) &&
  (loop.runtime.params.readsIsPreload ||
  (handler.storedShare < 0.5 && mod(position->Float.toInt, 16) !== 0))

// An onRollback handler hears of the rollback before any other handler starts.
let isReportingRollback = (loop: t) =>
  loop.runtime.params.hostState->HostState.hasRollbackToReport ||
    switch loop.batch {
    | Some({events, head}) if head < events->Array.length =>
      switch (events->Array.getUnsafe(head)).subject {
      | Rollback(_) => true
      | Item(_) => false
      }
    | _ => false
    }

// The next event to start early for the first time.
let findNext = (loop: t) => {
  let {front} = loop.rows
  let found = ref(NoneLeft)
  let look = (events: array<event>, ~from) => {
    let at = ref(from)
    while found.contents === NoneLeft && at.contents < events->Array.length {
      let event = events->Array.getUnsafe(at.contents)
      if event.position -. front > loop.eventsAhead {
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

let next = (loop: t) => loop->isReportingRollback ? NoneLeft : loop->findNext

let mayStartAgain = (loop: t, handler) =>
  startsStaleRunsAgain && handler.rerunSeconds > 0. && !loop.runtime.params.readsIsPreload

let mayStartAnyAgain = (loop: t) =>
  loop.handlers->Map.values->Iterator.toArray->Array.some(handler => loop->mayStartAgain(handler))

let startWalk = (loop: t) => {
  let passed = []
  let pass = (events, ~from, ~to) =>
    for at in from to to - 1 {
      let event = events->Array.getUnsafe(at)
      if event.run !== Null.null {
        passed->Array.push(event)->ignore
      }
    }
  switch loop.batch {
  | Some({events, head}) => events->pass(~from=head, ~to=events->Array.length)
  | None => ()
  }
  loop.chunks->Array.forEach(({events, next}) => events->pass(~from=0, ~to=next))
  loop.walk = Some({passed, at: 0})
  loop.rows.walk = loop.rows.walk + 1
  loop.readyToStart = 0
  loop.startedEvents = passed->Array.length
  loop.hasChangedSinceWalk = false
}

type progress =
  // A run goes on, and the loop once it did.
  | RunGoesOn
  // The event's run is over, and what it leaves is right.
  | MayBeStored(run)
  | Blocked
  // The batch is over, or there is none.
  | NoEvent

let runsAheadNow = (loop: t, next): Runtime.runsAhead =>
  switch (next, loop.batch) {
  | (Next(_), _) => GoOn
  | (NoneLeft, _) => AreOver
  // Memory has no room for the rows of any, however near.
  | (TooFar, _) if loop.eventsAhead === 0. => AreOver
  | (TooFar, Some({events, head})) if head < events->Array.length =>
    switch (events->Array.getUnsafe(head)).run->Null.toOption {
    | Some({missingRows: 0}) => WaitWithTheFront
    | _ => AreFarEnough
    }
  | (TooFar, _) => AreFarEnough
  }

// The event at its turn has nothing to do but wait, maybe for good.
let watchForStuck = (loop: t, ~goOn) =>
  switch loop.batch {
  | Some({events, head}) if head < events->Array.length =>
    let event = events->Array.getUnsafe(head)
    switch event.run->Null.toOption {
    | Some({status: Running | StoppedAtMiss, stuckTimer} as run)
      if stuckTimer === Null.null && !event.isStuck =>
      run.stuckTimer =
        (loop->clock).setTimeout(
          ~label=stuckLabel,
          () => {
            run.stuckTimer = Null.null
            event.isStuck = true
            if run.isAtTurn || run.mayCount || run.isPreload === Some(true) {
              run->printHeldLines
              run->RunWaits.goOnWithoutEffects
            } else {
              run.startsAgainAtTurn = true
            }
            goOn()
          },
          millisUntilStuck,
        )->Null.make
    | _ => ()
    }
  | _ => ()
  }

// Whether what the early run leaves is what its event is to.
let isRight = (loop: t, run: run) =>
  loop.rows->HandlerRows.isUnchanged(run, ~at=AtTurn) &&
    switch run.chains {
    | Some(chains) => chains === loop.runtime.params.chains
    | None => true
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

// Goes on once no microtask of the run is left, or as soon as it is over.
and awaitGo = (loop: t, run) => {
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
and endGo = (loop: t, run: run) => {
  run.isGoWatched = false
  if run.isRerun {
    let {handler} = run.event
    run.isRerun = false
    if run.hasAskedAnew {
      handler.rerunSeconds = loop.rows.bringSeconds *. earnedShare
    } else if !run.isAtTurn {
      handler.rerunSeconds = handler.rerunSeconds -. loop->clock->Clock.secondsSince(run.startedAt)
    }
  }
  if run.status === Running {
    if run.isStopping {
      if run.isCallWithheld {
        loop.withheldCalls = loop.withheldCalls + 1
      }
      run->RunWaits.stop
      if run.missing === 0 && !run.isCallWithheld {
        loop->complete(run)
      }
    } else if run->RunWaits.isHeldUp && run.missing === 0 {
      loop->complete(run)
    }
  }
  if run.isAtTurn {
    loop.rows->HandlerRows.readAtTurn
  }
}

// All the run waited for is there.
and complete = (loop: t, run: run) => {
  if !run.isAtTurn && !run.startsAgainAtTurn {
    switch run.status {
    | Running =>
      run.isReady = true
      loop.readyToGoOn->Array.push(run)->ignore
    | StoppedAtMiss =>
      run.isReady = true
      loop.readyToStart = loop.readyToStart + 1
    | Done | Failed(_) | Stored | Dropped => ()
    }
  }
  loop->wake
}

and end = (loop: t, run: run, status) => {
  let {event, startedAt} = run
  if run.status === Running {
    let isAborted = switch status {
    | Failed(exn) => exn->PreloadAbort.is
    | _ => false
    }

    // It came by a promise of another run, and that run is over.
    if isAborted && !run.countsAnyway {
      run.mayCount = false
    }

    // Its other branches may still ask for something.
    if !run.isStopping {
      run.status = isAborted && run.mayCount ? Failed(Utils.Error.make(keptPromiseMessage)) : status
      run->RunWaits.goOnWithoutEffects
      loop.hasChangedSinceWalk = true
    }
  }
  switch event.handler.stat {
  | Some(stat) =>
    let to = loop->clock->Clock.readTimeRef
    if run.isAtTurn && run.mayCount {
      stat->HostState.recordHandlerDuration(~duration=Clock.secondsBetween(~from=startedAt, ~to))
    } else {
      stat->HostState.recordPreload(~from=startedAt, ~to)
    }
  | None => ()
  }
  if loop.current->Null.toOption === Some(run) && !run.isStopping {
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
  let countsAnyway = isAtTurn && event.runsAtTurn >= runsAtTurn
  let run = {
    event,
    hostState: params.hostState,
    isAtTurn,
    // What handlers that read isPreload leave outside is right only at the event's turn. So
    // early runs of such an indexer are for what they find out, and one goes to its end.
    waitsForAnswers: params.readsIsPreload || event.earlyRuns > earlyRunsThatStop,
    status: Running,
    hasMissed: false,
    mayCount: isAtTurn || !params.readsIsPreload,
    countsAnyway,
    isPreload: None,
    isStopping: false,
    startsAgainAtTurn: false,
    isCallWithheld: false,
    isReady: false,
    isHeldBack: false,
    isRerun,
    hasAskedAnew: false,
    missing: 0,
    missingRows: 0,
    waits: Null.null,
    round: 0,
    isRoundOpen: false,
    holdsForEffects: !event.isStuck,
    isGoWatched: false,
    reads: Null.null,
    answerReads: Null.null,
    writes: Null.null,
    created: Null.null,
    chains: None,
    usedOutputs: Null.null,
    lines: Null.null,
    onStored: Null.null,
    printsLines: isAtTurn && event.isStuck,
    linesToSkip: event.printedLines,
    startedAt: loop->clock->Clock.readTimeRef,
    stuckTimer: Null.null,
  }
  event.run = run->Null.make

  // Before the handler starts, which may miss something at once.
  loop.current = event.run
  loop.rows.walked = isAtTurn ? Null.null : event.run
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
  loop->awaitGo(run)
}

and startAgain = (loop: t, event, ~isAtTurn, ~isRerun=false) => {
  loop->drop(event)
  loop->start(event, ~isAtTurn, ~isRerun)
}

and goOnWith = (loop: t, run) => {
  loop.rows->RunWaits.answerRound(run)
  loop->awaitGo(run)
}

and failBatch = (loop: t, batch, exn) => {
  loop.batch = None
  batch.reject(exn)
}

// Stores the events of the batch in order, until one has to run or to wait.
and handleBatch = (loop: t) =>
  switch loop.batch {
  | None => NoEvent
  | Some({events, head} as batch) if head === events->Array.length =>
    loop.batch = None
    loop.isBatchBeingTaken = true
    batch.resolve()
    NoEvent
  | Some({events, head} as batch) =>
    let event = events->Array.getUnsafe(head)
    switch (loop->handle(batch, event), event.subject) {
    | (MayBeStored(run), _) =>
      loop->store(run)
      batch.head = head + 1
      loop->handleBatch
    // Handlers of onRollback only read, so those of other chains don't wait for this one.
    | (Blocked, Rollback({chainId})) =>
      let chainsBefore = Set.fromArray([chainId])
      let isRunGoingOn = events->Array.some(event =>
        switch event {
        | {subject: Rollback({chainId}), position}
          if position > loop.rows.front && !(chainsBefore->Set.has(chainId)) =>
          chainsBefore->Set.add(chainId)
          loop->handle(batch, event) === RunGoesOn
        | _ => false
        }
      )
      isRunGoingOn ? RunGoesOn : Blocked
    | (progress, _) => progress
    }
  }

and goOnOnceReady = (loop: t, run: run) =>
  if run.missing === 0 && !run.isGoWatched {
    loop->goOnWith(run)
    RunGoesOn
  } else {
    Blocked
  }

and startAtTurn = (loop: t, event) => {
  let isRerun = switch event.run->Null.toOption {
  | Some({isAtTurn: false} as run) => !(loop.rows->HandlerRows.isUnchanged(run, ~at=AtTurn))
  | _ => false
  }
  loop->startAgain(event, ~isAtTurn=true, ~isRerun)
  RunGoesOn
}

// The event has its turn.
and handle = (loop: t, batch, event) =>
  switch (event.run->Null.toOption, loop.readFailure) {
  | (None, _) => loop->startAtTurn(event)
  | (Some({isAtTurn: true, status: Done | Failed(_) | StoppedAtMiss}), Some(exn)) =>
    loop->failBatch(batch, exn)
    NoEvent
  | (Some({isAtTurn: true} as run), _) =>
    switch run.status {
    | Running if run->RunWaits.isHeldUp => loop->goOnOnceReady(run)
    | Running => Blocked
    | Done if !run.mayCount => loop->startAtTurn(event)
    // Rows it left unawaited, which it may yet create.
    | Done if run->RunWaits.isHeldUp => loop->goOnOnceReady(run)
    | Done => MayBeStored(run)
    | Failed(exn) if run.mayCount =>
      run->printHeldLines
      loop->failBatch(batch, loop->eventError(event, exn))
      NoEvent
    | Failed(_) | StoppedAtMiss | Stored | Dropped => loop->startAtTurn(event)
    }
  | (Some(run), _) =>
    switch run.status {
    // A handler that tells preload runs apart may count on one being over.
    | Running if run.isPreload === Some(true) =>
      run->RunWaits.isHeldUp ? loop->goOnOnceReady(run) : Blocked
    | Running if run.mayCount && loop->isRight(run) => Blocked
    // A run at its turn would wait for the same rows, though maybe not for the same effects.
    | Running | StoppedAtMiss
      if run.missingRows > 0 &&
      run.missing === run.missingRows &&
      !run.startsAgainAtTurn &&
      !run.isCallWithheld &&
      loop->isRight(run) =>
      Blocked
    | Done =>
      let isStored = run.mayCount && !loop.runtime.params.readsIsPreload && loop->isRight(run)
      let {handler} = event
      handler.storedShare =
        handler.storedShare +. ((isStored ? 1. : 0.) -. handler.storedShare) *. 0.02
      isStored ? MayBeStored(run) : loop->startAtTurn(event)
    | Running | StoppedAtMiss | Failed(_) | Stored | Dropped => loop->startAtTurn(event)
    }
  }

// Goes on with the walk until a run does, or for so many events.
and walkOn = (loop: t, walk) => {
  let {rows} = loop
  let {passed} = walk
  let until = Math.Int.min(passed->Array.length, walk.at + eventsPassedPerStep)
  let progress = ref(Blocked)
  while progress.contents === Blocked && walk.at < until {
    let event = passed->Array.getUnsafe(walk.at)
    walk.at = walk.at + 1
    switch event.run->Null.toOption {
    | None => ()
    | Some(run) =>
      let isAllowedToCall =
        run.isCallWithheld &&
        !(rows->HandlerRows.isUnsettled(run, ~by=1)) &&
        rows->HandlerRows.isUnchanged(run, ~at=InWalk)
      let isToStartAgain = run.isReady && run.status === StoppedAtMiss
      let isStale =
        !run.isAtTurn &&
        loop->mayStartAgain(event.handler) &&
        !(rows->HandlerRows.isUnchanged(run, ~at=InWalk))
      if isAllowedToCall {
        loop->startAgain(event, ~isAtTurn=false)
        progress := RunGoesOn
      } else if isStale && rows->HandlerRows.isUnsettled(run, ~by=runsToGuessPast) {
        if isToStartAgain {
          run.isReady = false
          run.isHeldBack = true
        }
        rows->HandlerRows.noteUnsettled(run, ~by=runsToGuessPast)
        rows->HandlerRows.leave(run)
      } else if isStale || isToStartAgain || run.isHeldBack {
        if isStale {
          event.earlyRuns = 0
        }
        loop->startAgain(event, ~isAtTurn=false, ~isRerun=isStale && !isToStartAgain)
        progress := RunGoesOn
      } else {
        loop->pass(run)
      }
    }
  }
  if walk.at === passed->Array.length {
    loop.walk = None
  }
  progress.contents
}

// The events after it see what it wrote.
and pass = (loop: t, run) => {
  if loop.rows.hasCalledEffects || loop->mayStartAgain(run.event.handler) {
    loop.rows->HandlerRows.noteUnsettled(run)
  }
  loop.rows->HandlerRows.leave(run)
}

and step = (loop: t) =>
  try loop->goOn catch {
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
and goOn = (loop: t) => {
  switch loop.current->Null.toOption {
  | Some(run) =>
    loop.current = Null.null
    loop->endGo(run)
    if loop.rows.walked->Null.toOption === Some(run) {
      loop.rows.walked = Null.null
      if run.status !== Dropped && run.status !== Stored {
        loop->pass(run)
      }
    }
  | None => ()
  }
  let isOver = ref(loop.isBatchBeingTaken)
  while !isOver.contents {
    if loop->isStopped {
      loop.batch->Option.forEach(batch => loop->failBatch(batch, HostState.stoppedWhileReading()))
      isOver := true
    } else {
      switch loop->handleBatch {
      | RunGoesOn => isOver := true
      | NoEvent if loop.isBatchBeingTaken => isOver := true
      | NoEvent | Blocked | MayBeStored(_) =>
        loop.stepsSinceTurn = loop.stepsSinceTurn + 1
        if (
          mod(loop.stepsSinceTurn, stepsBetweenClockReads) === 0 &&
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
          isOver := loop->runEarly
        }
      }
    }
  }
}

// Whether a run goes on, or there is nothing to do.
and runEarly = (loop: t) =>
  switch (loop.readyToGoOn->Array.shift, loop.walk) {
  | (Some({status: Running, isReady: true} as run), _) =>
    loop->goOnWith(run)
    true
  | (Some(_), _) => false
  | (None, Some(walk)) => loop->walkOn(walk) === RunGoesOn
  | (None, None) if loop.readyToStart * startedPerReadyEvent > loop.startedEvents =>
    loop->startWalk
    false
  | (None, None) =>
    switch loop->next {
    | Next(event) =>
      loop->start(event, ~isAtTurn=false)
      true
    | TooFar | NoneLeft
      if loop.readyToStart > 0 ||
        (loop.hasChangedSinceWalk && (loop.withheldCalls > 0 || loop->mayStartAnyAgain)) =>
      loop->startWalk
      false
    | (TooFar | NoneLeft) as next =>
      loop.isIdle = true
      loop.idleSince = loop->clock->Clock.readTimeRef
      loop->watchForStuck(~goOn=() => loop->wake)
      loop.rows->HandlerRows.handOver(~runsAhead=loop->runsAheadNow(next))
      true
    }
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
    readyToStart: 0,
    startedEvents: 0,
    withheldCalls: 0,
    hasChangedSinceWalk: false,
    current: Null.null,
    isTickAsked: false,
    isIdle: true,
    isTurnAsked: false,
    stepsSinceTurn: 0,
    turnedAt: now,
    idleSince: now,
    secondsWaited: 0.,
    readFailure: None,
  }
  rows.listener = {
    completed: run => loop->complete(run),
    refused: run => {
      run.startsAgainAtTurn = true
      if run.status === Running {
        run->RunWaits.stop
      }
      loop->wake
    },
    readAtTurnFailed: exn => {
      loop.readFailure = Some(exn)
      switch loop.batch {
      | Some({events, head}) =>
        switch (events->Array.getUnsafe(head)).run->Null.toOption {
        | Some({isAtTurn: true} as run) =>
          run->RunWaits.failReads(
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
    goStarted: run =>
      if loop.current->Null.toOption !== Some(run) {
        // It goes on by itself, after a wait of its own. So it may have given up on an effect,
        // as `Promise.race` does.
        run->RunWaits.stopWaitingForEffects
        onTick(() =>
          RunScope.outside(() => {
            loop->endGo(run)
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
        chunk.events->Array.forEach(event => loop->drop(event))
        false
      } else {
        true
      }
    )

// Every item handed over may be of blocks a rollback took back.
let dropChunks = (loop: t) => {
  loop->dropWhere(_ => true)
  loop.walk = None
  loop.readyToGoOn = []
  loop.rows.walked = Null.null
  loop.rows->HandlerRows.startRollback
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
