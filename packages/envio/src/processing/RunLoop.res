// Runs the handlers of the events, one after another, on the rows at hand, and tells Rust what
// they did, which tells which runs count and which events are to run again.
//
// Most events run in order, on rows Rust told are right. Of a stretch of those it hears from
// which to which it goes, and once of each row what the last of them left.
//
// A run that asks for a row or an output that isn't at hand is aborted, once it asked for all it can.
// Nothing of it is left but its log lines. So here are only the items, the rows at hand, and
// of the events not stored what their handler printed or failed with.
//
// Handlers that read `context.isPreload` are the exception. Their early runs find out what an
// event needs, for the rows to be at hand, and never count. The run that does comes at the event's
// turn, one after another, awaits what isn't at hand and is never aborted: what follows happens
// once per event. Rust hears of what both look up, and of those that count as run in order.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RowsFromRust

// Runs never let the event loop turn while there are more, and Rust hears of what they did
// as it turns.
let maxSecondsWithoutTurn = 0.005

// Unless its handler read that the run counts, one is repeated that waited for rows, which then
// are at hand, or for a promise an aborted run of another event left behind. It may find the next.
let maxRepeatedRuns = 2

// The event at the front is stuck: what its handler printed is shown.
let millisUntilStuck = 5_000

let keptPromiseMessage = "The handler waits for a promise that another run of a handler made and that Envio aborted. Handlers start for many events before their turn, and such a run ends once it asks `context` for something that has to be loaded. So don't keep a promise outside the handler, for example in a map at the top of the file: keep the value once it is there. An effect with `cache: true` keeps its output for you."

// Most runs await nothing.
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

// Starts the next run, or waits.
and step = (loop: t) => {
  if loop.foundIsPreload {
    loop.foundIsPreload = false
    let isPreload = ({run}: event) =>
      run->Null.toOption->Option.mapOr(false, ({isPreload}) => isPreload)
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
    // Rust can do nothing about part of a stretch, but calls wait for others.
    if loop.stretch === Null.null || loop.callsOver->Utils.Array.notEmpty || loop->readsIsPreload {
      if loop->readsIsPreload {
        // The last run of a batch waits until Rust stored all of it.
        loop->tellOfStretch(~end=loop->ranUntil)
      }
      loop->handOver
    }
    NodeJs.setImmediate(() => loop->turn)
  } else {
    switch loop.told->Array.get(0) {
    | Some(told) => loop->goOnWith(told, ~now)
    | None if loop->readsIsPreload =>
      switch loop->RunOrder.nextAfterPreloads {
      | Some({position, isPreload: true}) =>
        loop.nextPreload = Math.max(loop.nextPreload, position +. 1.)
        loop->start(position, ~isFresh=true, ~isPreload=true, ~awaitsAnswers=true, ~startedAt=now)
      | Some({position}) =>
        loop.nextFresh = position +. 1.
        if loop.stretch === Null.null {
          loop->startStretch(~from=position)
        }
        loop->start(position, ~isFresh=true, ~awaitsAnswers=true, ~startedAt=now)
      | None => loop->rest(~now)
      }
    | None =>
      switch loop->RunOrder.nextInOrder {
      | Some(position) =>
        if position > loop.nextFresh {
          // Rust is to have those left out run first.
          loop->isIrregular
        }
        loop.nextFresh = position +. 1.
        loop->start(position, ~isFresh=true, ~startedAt=now)
      | None => loop->rest(~now)
      }
    }
  }
}

and rest = (loop: t, ~now) => {
  loop->tellOfStretch(~end=loop->ranUntil)
  loop->RunOrder.tellOfFailure
  loop->handOver
  loop.isIdle = true
  loop.idleSince = now
  loop->watchForStuck
}

// The event at the front has nothing to do but wait, maybe for good.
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
            run.asked->Array.forEach(asked => asked.isAlone = asked.askedFor->isForOutput)
            loop->answerNextRound(run)
          })
        },
        millisUntilStuck,
      )->Null.make
  | _ => ()
  }

and goOnWith = (loop: t, {message, at} as told, ~now) => {
  let {positions, firstPosition, ?onOwnRows, awaitsAnswers} = message
  if at === 0 {
    loop->introduceCells(message)
    loop->takeAnswers(message)
  }
  if at < positions->TypedArray.length {
    told.at = at + 1
    let position = firstPosition +. positions->TypedArray.get(at)->Option.getUnsafe->Int.toFloat
    let hasOwnRows = onOwnRows === Some(position)
    loop->start(
      position,
      ~isFresh=false,
      ~hasOwnRows,
      ~awaitsAnswers=hasOwnRows && awaitsAnswers,
      ~withRows=(message, at),
      ~startedAt=now,
    )
  } else {
    loop.told->Array.shift->ignore
    if message.forgetsRows {
      let end = loop->ranUntil
      let isInOrder = loop.stretch !== Null.null
      loop->endStretch(~end)
      loop->push(ForgetsRows, 0.)
      loop->forgetRows
      if loop->readsIsPreload {
        loop.forgottenIn = loop.handOvers
        loop.forgottenUntil = end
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
  ~isFresh,
  ~hasOwnRows=false,
  ~awaitsAnswers=false,
  ~isPreload=false,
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
  event.hadPreload = event.hadPreload || isPreload
  if !isFresh {
    loop->endStretch(~end=loop.nextFresh)
  }
  let isInOrder = loop.stretch !== Null.null && !isPreload
  let run = {
    event,
    hostState: loop.runtime.hostState,
    status: Running,
    isInOrder,
    isAtTurn: isInOrder || position === loop.front,
    isPreload,
    toldIsPreload: false,
    toldItCounts: false,
    hasWaited: false,
    hasWaitedForRows: false,
    lookedUpIn: -1,
    holdsForOutputs: loop->readsIsPreload,
    refusedRead: None,
    hasMissed: false,
    hasReadTooMuch: false,
    readsCount: 0,
    ownRows: hasOwnRows ? Map.make()->Null.make : Null.null,
    ownFilters: Null.null,
    awaitsAnswers,
    lacksOutput: false,
    asked: noneAsked,
    round: 0,
    asksMade: 0,
    isRoundOpen: false,
    goesOnByItself: false,
    isBurstWatched: false,
    writes: Null.null,
    outputsUsed: Null.null,
    onStored: Null.null,
    lines: Null.null,
    linesMade: 0,
    refusals: 0,
    startedAt,
  }
  event.run = run->Null.make
  if isInOrder {
    loop.reads->setLength(0)
  } else if !isPreload {
    loop->tellOf(Starts, position)
  }
  switch withRows {
  | Some(({rowEnds, filters: {runEnds}} as message, at)) =>
    let from = at === 0 ? 0 : rowEnds->TypedArray.get(at - 1)->Option.getUnsafe
    for at in from to rowEnds->TypedArray.get(at)->Option.getUnsafe - 1 {
      loop->takeRow(message, at, (cell, row) => {
        loop->putRowOf(cell, row, ~position, ~leftAt=0.)
        loop->noteLeft(cell)
        run.ownRows->Null.toOption->Option.forEach(ownRows => ownRows->Map.set(cell, row))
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
  if run.awaitsAnswers {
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
    // By way of a microtask: a tick asked for in a tick comes before the microtasks do.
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
  | Running if run.isPreload =>
    loop->leaveExpected(run)
    run.status = status
    loop->recordSeconds(run)
    run.refusedRead->Option.forEach(exn => loop->failBatch(exn))
  | Running
    if run.isInOrder &&
    run.awaitsAnswers &&
    !run.toldItCounts &&
    run.event.repeatedRuns < maxRepeatedRuns &&
    run.event.position === loop.nextFresh -. 1. &&
    run.refusedRead === None &&
    (run.hasWaitedForRows ||
    switch status {
    | Failed(exn) => exn->PreloadAbort.is
    | _ => false
    }) =>
    loop->recordSeconds(run)
    run->drop
    run.event.repeatedRuns = run.event.repeatedRuns + 1
    loop.nextFresh = run.event.position
  | Running =>
    if !run.isInOrder {
      loop->goOnTellingOf(run)
    }
    run.status = switch status {
    | Over =>
      switch switch loop.stretch->Null.toOption {
      | Some(stretch) if run.isInOrder => loop->addToStretch(run, stretch)
      | _ =>
        loop->keepWritten(run)
        loop->push(IsOver, 0.)
      } {
      | () => Over
      | exception exn => Failed(exn)
      }
    | Failed(exn) if exn->PreloadAbort.is => Failed(Utils.Error.make(keptPromiseMessage))
    | status => status
    }
    if run.status !== Over && !(run.isInOrder && run.awaitsAnswers) {
      loop->leaveOrder(run)
      loop->isIrregular
      loop->push(Fails, 0.)
    }
    loop->recordSeconds(run)
  | Aborted | Over | Failed(_) | Stored | Dropped => ()
  }
  if loop.current->Null.toOption === Some(run) {
    loop.current = Null.null

    // What the batch waits for.
    if run.isInOrder && run.event.isLastOfChunk {
      loop->handOver
    }
    loop->step
  } else {
    loop->wake(~turn)
  }
}

// What `context.isPreload` is in the run. Only one that counts reads false.
let readIsPreload = (loop: t, run: run) => {
  if !(loop->readsIsPreload) {
    // No source told. This one goes on as a preload run, and all else runs again.
    loop.runtime.readsIsPreload = true
    loop.foundIsPreload = true
    run.isPreload = true
    run.isInOrder = false
    run.awaitsAnswers = true
    run.hasWaited = run.hasMissed
    run.hasMissed = false
    loop->wake(~turn)
  }
  if run.isPreload {
    run.toldIsPreload = true
  } else {
    run.toldItCounts = true
  }
  run.isPreload
}

// The event runs again once what the run asked for is there.
let missed = (loop: t, run: run) => {
  run.hasMissed = true
  if run.goesOnByItself && !run.isBurstWatched {
    run.isBurstWatched = true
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
    told: [],
    usesFilters: false,
    leftSince: [],
    nextFresh: 1.,
    mayStartUntil: 0.,
    nextPreload: 1.,
    forgottenIn: -1,
    rowsPutBackIn: -1,
    heardOf: 0,
    forgottenUntil: 0.,
    expectedRows: Map.make(),
    foundIsPreload: false,
    handlers: Map.make(),
    eventsPerProbe: 1.,
    stretch: Null.null,
    reads: [],
    irregularIn: -1,
    keepsBlocks: (runtime.hostState->HostState.config).userEntities->Array.some(({storage}) =>
      storage.clickhouse
    ),
    checksRowsBefore: 0.,
    log: Uint32Array.fromLength(4_096),
    logLength: 0,
    logFrom: 1.,
    logOf: 0.,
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
