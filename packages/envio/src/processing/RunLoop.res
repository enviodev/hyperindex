// Runs the handlers of the events one after another on the rows at hand, and tells Rust what each
// run did. Rust tells which runs count and which events have to run again.
//
// Most events run in order, on rows that Rust said are right. Of a stretch of those it only hears
// where it starts and ends, and how each row was left by the last of them.
//
// A run that asks for a row or an output that isn't at hand is aborted at the end of its burst,
// when it has asked for all it can. Its log lines are printed only if it counts.
//
// Handlers that read `context.isPreload` are the exception. Their early runs find out what an event
// needs, and never count. The run that counts comes at the turn of the event, waits for what
// isn't at hand and is never aborted, so what comes after `context.isPreload` was read happens
// once per event.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RowsFromRust

// Runs follow each other without letting the event loop turn. After this long it has to, and Rust
// hears of what they did.
let maxSecondsWithoutTurn = 0.005

// How often the run that counts is repeated because it waited for rows, which then are at hand, or
// because it waited for a promise that an aborted run of another event had left. It isn't
// repeated once the handler read `context.isPreload`.
let maxRepeatedRuns = 2

// After this long at the front, an event is stuck, and the lines its handler logged are printed.
let millisUntilStuck = 5_000

let keptPromiseMessage = "The handler waits for a promise that another run of a handler made and that Envio aborted. Handlers start for many events before their turn, and such a run ends once it asks `context` for something that has to be loaded. So don't keep a promise outside the handler, for example in a map at the top of the file: keep the value once it is there. An effect with `cache: true` keeps its output for you."

// Shared by all runs, because most of them wait for nothing.
let noneAsked = []

// What a handler returns needn't be a promise.
let onOutcome: (
  promise<unit>,
  unit => unit,
  exn => unit,
) => unit = %raw(`(handled, onDone, onFailed) => {
  Promise.resolve(handled).then(onDone, onFailed);
}`)

let invoke = ({runtime, context}: t, subject: HandlerRun.subject) =>
  switch subject {
  | Item(item) => runtime->HandlerRuntime.invokeHandler(~context, item)
  | Rollback({handler, rollback}) => handler({rollback, context})
  }

let rec turn = (loop: t) => {
  loop.turnedAt = loop->clock->Clock.readTimeRef
  loop->step
}

// Starts the next run, or goes idle.
and step = (loop: t) => {
  if loop.foundIsPreload {
    loop.foundIsPreload = false
    let isPreload = ({run}: event) =>
      run->Null.toOption->Option.mapOr(false, ({kind}) => kind === Preload)
    let kept =
      loop.events
      ->Array.filter(isPreload)
      ->Array.map(event => {
        let {run} = event
        event.run = Null.null
        (event, run)
      })
    loop->forgetRuns
    kept->Array.forEach(((event, run)) => {
      event.run = run
      event.hadPreload = true
      run->Null.toOption->Option.forEach(run => loop.awaiting->Array.push(run)->ignore)
    })
    loop->askAgain
    loop->handOver(~startsOverAt=loop.front +. loop.events->Array.length->Int.toFloat)
  }
  let now = loop->clock->Clock.readTimeRef
  if loop.runtime.hostState->HostState.isStopped {
    loop->endBatch(HostState.stoppedWhileReading())
  } else if Clock.secondsBetween(~from=loop.turnedAt, ~to=now) >= maxSecondsWithoutTurn {
    // A stretch is handed over once it is over: Rust can do nothing with part of it. But calls that
    // ended may let others start.
    if loop.stretch === Null.null || loop.callsOver->Utils.Array.notEmpty || loop->readsIsPreload {
      if loop->readsIsPreload {
        // A batch may be stored up to here, while the handler of the next event still waits.
        loop->tellOfStretch(~end=loop->ranUntil)
      }
      loop->handOver
    }
    NodeJs.setImmediate(() => loop->turn)
  } else {
    switch loop.messages->Array.get(0) {
    | Some(told) => loop->startNextNamedRun(told, ~now)
    | None if loop->readsIsPreload =>
      switch loop->RunOrder.nextRunWithPreloads {
      | Some({position, isPreload: true}) =>
        loop.nextEventToPreload = Math.max(loop.nextEventToPreload, position +. 1.)
        loop->start(position, ~kind=Preload, ~startedAt=now)
      | Some({position}) =>
        loop.nextEventInOrder = position +. 1.
        if loop.stretch === Null.null {
          loop->startStretch(~from=position)
        }
        loop->start(position, ~kind=OnceInOrder, ~startedAt=now)
      | None => loop->goIdle(~now)
      }
    | None =>
      switch loop->RunOrder.nextEventToStart {
      | Some({position, leavesOthers}) =>
        if loop.stretch === Null.null && position > loop.firstNeverStarted {
          // Rust names the events passed over.
          loop->noteOutOfOrder
          if leavesOthers {
            loop->pushEntry(LeavesThoseBefore, position -. loop.logCountsFrom)
          }
        }
        loop.nextEventInOrder = position +. 1.
        loop->start(position, ~kind=loop.stretch === Null.null ? Early : InOrder, ~startedAt=now)
      | None => loop->goIdle(~now)
      }
    }
  }
}

and goIdle = (loop: t, ~now) => {
  loop->tellOfStretch(~end=loop->ranUntil)
  loop->tellOfFailure
  loop->handOver
  loop.isIdle = true
  loop.idleSince = now
  loop->watchForStuck
}

// Notices an event at the front that waits for long, maybe for ever.
and watchForStuck = (loop: t) =>
  switch (loop.batch, loop.events->Array.get(0)) {
  | (Some({end}), Some({isStuck: false} as event))
    if event.position < end && loop.stuckTimer === Null.null =>
    loop.stuckTimer =
      (loop->clock).setTimeout(
        ~label="handler that is stuck",
        () => {
          loop.stuckTimer = Null.null
          event.isStuck = true
          event.run
          ->Null.toOption
          ->Option.forEach(run => {
            printHeldLines(run)
            run.asked->Array.forEach(asked =>
              asked.goesOnWithoutTheOthers = asked.askedFor->isForOutput
            )
            loop->answerNextRound(run)
          })
        },
        millisUntilStuck,
      )->Null.make
  | _ => ()
  }

and startNextNamedRun = (loop: t, {message, at} as told, ~now) => {
  let {positions, firstPosition, ?onOwnRows, awaitsAnswers} = message
  if at === 0 {
    loop->introduceCells(message)
    loop->takeAnswers(message)
  }
  if at < positions->TypedArray.length {
    told.at = at + 1
    let position = firstPosition +. positions->TypedArray.get(at)->Option.getUnsafe->Int.toFloat
    loop->start(
      position,
      ~kind=onOwnRows === Some(position) ? OnOwnRows({rows: Map.make(), awaitsAnswers}) : Early,
      ~withRows=(message, at),
      ~startedAt=now,
    )
  } else {
    loop.messages->Array.shift->ignore
    if message.forgetsRows {
      let end = loop->ranUntil
      let isInOrder = loop.stretch !== Null.null
      loop->endStretch(~end)
      loop->pushEntry(ForgetsRows, 0.)
      loop->forgetRows
      if loop->readsIsPreload {
        loop.lastHandOverThatForgotRows = loop.handOvers
        loop.frontFromWhichMemoryIsRight = end
        if isInOrder {
          loop->startStretch(~from=end)
        }
        loop->askAgain
      }
    }
    loop->step
  }
}

and start = (
  loop: t,
  position,
  ~kind,
  // Rust named the event, and tells of these.
  ~withRows: option<(Runtime.runHandlers, int)>=?,
  ~startedAt,
) => {
  let event =
    loop.events
    ->Array.get((position -. loop.front)->Float.toInt)
    ->Option.getOrThrow(~message="Internal error: Rust named an event that is stored.")
  switch event.run->Null.toOption {
  | Some(before) =>
    if before.status === Running {
      loop->recordSeconds(before)
    }
    before->drop
  | None => event.handler.eventsSinceMiss = event.handler.eventsSinceMiss + 1
  }
  event.hadPreload = event.hadPreload || kind === Preload
  event.runs = event.runs + 1
  loop.firstNeverStarted = Math.max(loop.firstNeverStarted, position +. 1.)
  if kind === Early && withRows === None {
    event.isStartedEarly = position > loop.front
  }
  if withRows !== None {
    loop->endStretch(~end=loop.nextEventInOrder)
  }
  let run = {
    event,
    hostState: loop.runtime.hostState,
    status: Running,
    kind,
    isAtTurn: kind === InOrder || kind === OnceInOrder || position === loop.front,
    toldIsPreload: false,
    toldItCounts: false,
    hasWaited: false,
    hasWaitedForRows: false,
    lastHandOverThatLooksUp: -1,
    holdsForOutputs: loop->readsIsPreload,
    refusedRead: None,
    hasMissed: false,
    hasReadTooMuch: false,
    readsCount: 0,
    ownFilters: Null.null,
    lacksOutput: false,
    asked: noneAsked,
    round: 0,
    asksMade: 0,
    isRoundOpen: false,
    awaitsOwnWork: false,
    isEndOfBurstWatched: false,
    writes: Null.null,
    outputsUsed: Null.null,
    onStored: Null.null,
    lines: Null.null,
    linesMade: 0,
    refusals: 0,
    startedAt,
  }
  event.run = run->Null.make
  if run->isInOrder {
    loop.reads->setLength(0)
  } else if kind !== Preload {
    loop->startEntriesOf(Starts, position)
  }
  switch withRows {
  | Some(({rowEnds, filters: {runEnds}} as message, at)) =>
    let from = at === 0 ? 0 : rowEnds->TypedArray.get(at - 1)->Option.getUnsafe
    for at in from to rowEnds->TypedArray.get(at)->Option.getUnsafe - 1 {
      loop->takeRow(message, at, (cell, row) => {
        loop->putRowOf(cell, row, ~position, ~leftAt=0.)
        loop->noteRowPutAtHand(cell)
        run->ownRows->Option.forEach(ownRows => ownRows->Map.set(cell, row))
      })
    }
    loop->takeFilters(
      run,
      message,
      ~from=at === 0 ? 0 : runEnds->TypedArray.get(at - 1)->Option.getUnsafe,
      ~end=runEnds->TypedArray.get(at)->Option.getUnsafe,
    )
  | None => ()
  }
  if run->awaitsAnswers {
    loop.awaiting->Array.push(run)->ignore
  }
  loop.current = run->Null.make
  switch RunScope.enter(Handler(run), invoke, loop, event.subject) {
  | handled =>
    handled->onOutcome(
      () => loop->end(run, Over),
      exn => loop->end(run, Failed(exn->Utils.prettifyExn)),
    )
  | exception exn =>
    Microtasks.resolved
    ->Promise.thenResolve(() => loop->end(run, Failed(exn->Utils.prettifyExn)))
    ->ignore
  }
  if !loop.isTickAsked {
    loop.isTickAsked = true
    // It is asked for from a microtask, because a `nextTick` asked for within another one would run
    // before the microtasks of the run do.
    Microtasks.resolved
    ->Promise.thenResolve(() =>
      Microtasks.onceOver(() => {
        loop.isTickAsked = false
        switch loop.current->Null.toOption {
        | Some(run) =>
          loop.current = Null.null
          loop->endBurst(run)
          loop->step
        | None => ()
        }
      })
    )
    ->ignore
  }
}

and end = (loop: t, run: run, status) => {
  let status = run.refusedRead->Option.mapOr(status, exn => Failed(exn))
  switch run.status {
  | Running if run.hasMissed || run.hasReadTooMuch => loop->endBurst(run)
  | Running if run.kind === Preload =>
    loop->noteRowsPreloadLeaves(run)
    run.status = status
    loop->recordSeconds(run)
    run.refusedRead->Option.forEach(exn => loop->failBatch(exn))
  | Running
    if run.kind === OnceInOrder &&
    !run.toldItCounts &&
    run.event.repeatedRuns < maxRepeatedRuns &&
    run.event.position === loop.nextEventInOrder -. 1. &&
    run.refusedRead === None &&
    (run.hasWaitedForRows ||
    switch status {
    | Failed(exn) => exn->PreloadAbort.is
    | _ => false
    }) =>
    loop->recordSeconds(run)
    run->drop
    run.event.repeatedRuns = run.event.repeatedRuns + 1
    loop.nextEventInOrder = run.event.position
  | Running =>
    if !(run->isInOrder) {
      loop->goOnWithEntriesOf(run)
    }
    run.status = switch status {
    | Over =>
      switch switch loop.stretch->Null.toOption {
      | Some(stretch) if run->isInOrder => loop->addToStretch(run, stretch)
      | _ =>
        loop->keepWritten(run)
        loop->pushEntry(IsOver, 0.)
      } {
      | () => Over
      | exception exn => Failed(exn)
      }
    | Failed(exn) if exn->PreloadAbort.is => Failed(Utils.Error.make(keptPromiseMessage))
    | status => status
    }
    if run.status !== Over && run.kind !== OnceInOrder {
      loop->leaveOrder(run)
      loop->noteOutOfOrder
      loop->pushEntry(Fails, 0.)
    }
    loop->recordSeconds(run)
  | Aborted | Over | Failed(_) | Stored | Dropped => ()
  }
  if loop.current->Null.toOption === Some(run) {
    loop.current = Null.null

    // The batch may end here.
    if run->isInOrder && run.event.isLastOfChunk {
      loop->handOver
    }
    loop->step
  } else {
    loop->wake(~turn)
  }
}

// What `context.isPreload` is in the run. It is false only in the run that counts.
let readIsPreload = (loop: t, run: run) => {
  if !(loop->readsIsPreload) {
    // No handler source names it, so this is the first to know. The run goes on as a preload run,
    // and every other one starts over.
    loop.runtime.readsIsPreload = true
    loop.foundIsPreload = true
    run.kind = Preload
    run.hasWaited = run.hasMissed
    run.hasMissed = false
    loop->wake(~turn)
  }
  let isPreload = run.kind === Preload
  if isPreload {
    run.toldIsPreload = true
  } else {
    run.toldItCounts = true
  }
  isPreload
}

// The run asked for something that isn't at hand, so it is aborted at the end of its burst.
let missed = (loop: t, run: run) => {
  run.hasMissed = true
  run.event.handler.eventsSinceMiss = 0
  if run.awaitsOwnWork && !run.isEndOfBurstWatched {
    run.isEndOfBurstWatched = true
    Microtasks.onceOver(() =>
      RunScope.outside(() => {
        loop->endBurst(run)
        loop->wake(~turn)
      })
    )
  }
}

let make = (runtime: HandlerRuntime.t): t => {
  let {hostState} = runtime
  let now = hostState->HostState.clock->Clock.readTimeRef
  let layouts = hostState->HostState.runtime->StorageClient.layouts
  {
    runtime,
    context: %raw(`null`),
    entityWriters: index => (layouts.entities->Array.getUnsafe(index)).fields->StagedRows.writersOf,
    epoch: 0,
    events: [],
    front: 1.,
    chunks: [],
    batch: None,
    tables: [],
    tableOf: Map.make(),
    cellsByNumber: Map.make(),
    messages: [],
    usesFilters: false,
    leftSince: [],
    nextEventInOrder: 1.,
    firstNeverStarted: 1.,
    mayStartUntil: 0.,
    nextEventToPreload: 1.,
    lastHandOverThatForgotRows: -1,
    lastHandOverThatHoldsBackNewEvents: -1,
    handOversRustHadTaken: 0,
    frontFromWhichMemoryIsRight: 0.,
    rowsPreloadsLeft: Map.make(),
    handlers: Map.make(),
    foundIsPreload: false,
    eventsPerProbe: 1.,
    stretch: Null.null,
    reads: [],
    lastHandOverOutOfOrder: -1,
    lastHandOverWithRuns: -1,
    keepsBlocks: (runtime.hostState->HostState.config).userEntities->Array.some(({storage}) =>
      storage.clickhouse
    ),
    checksRowsBefore: 0.,
    log: Uint32Array.fromLength(4_096),
    logLength: 0,
    logCountsFrom: 1.,
    logIsAbout: 0.,
    handOvers: 0,
    named: {namedCells: [], keptFrom: 0},
    written: Map.make(),
    addedTables: [],
    filterKinds: Map.make(),
    addedKinds: [],
    callsOf: Map.make(),
    effects: [],
    callsByNumber: Map.make(),
    nextCall: 0,
    addedEffects: [],
    addedCalls: [],
    awaitedOutputs: [],
    callsOver: [],
    isWakeAsked: false,
    outputsLetGoOf: [],
    unnumbered: [],
    current: Null.null,
    isTickAsked: false,
    isIdle: true,
    isFrontWaiting: false,
    turnedAt: now,
    idleSince: now,
    secondsWaited: 0.,
    stuckTimer: Null.null,
    awaiting: [],
    abort: Null.null,
  }
}
