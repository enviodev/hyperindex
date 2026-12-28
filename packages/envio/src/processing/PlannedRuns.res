// Runs the handlers of the events, one after another, on the rows at hand, and tells Rust what
// they did, which tells which runs count and which events are to run again.
//
// Most events run in order, on rows Rust told are right. Of a stretch of those it hears from
// which to which it goes, and once of each row what the last of them left.
//
// A run that asks for a row or an output that isn't at hand is aborted, once it asked for all it can.
// Nothing of it is left but its log lines. So here are only the items, the rows at hand, and
// of the events not stored what their handler printed or failed with.

open PlannedRun
open PlannedLoop
open RunLog

// Runs never let the event loop turn while there are more, and Rust hears of what they did
// as it turns.
let maxSecondsWithoutTurn = 0.005

// More than handlers read. The rows at hand may never have been together, and lead a run in a
// circle.
let maxReads = 10_000

// Unless its handler read that the run counts, one is repeated that waited for rows, which then
// are at hand, or for a promise an aborted run of another event left behind. It may find the next.
let maxRepeatedRuns = 2

// The event at the front is stuck: what its handler printed is shown.
let millisUntilStuck = 5_000

let earlyRefusalMessage = "Storage couldn't read what the handler asked for."

// Most runs await nothing.
let noneAsked = []

let abortNow = (loop: t) =>
  switch loop.abort->Null.toOption {
  | Some({reject}) =>
    loop.abort = Null.null
    reject(PreloadAbort.error)
  | None => ()
  }

let makeAbort = (loop: t, run: run) =>
  switch loop.abort->Null.toOption {
  // One that tries until it works would never end.
  | _ if run.refusals > maxRefusals => Promise.make((_, _) => ())
  | Some({promise}) => promise
  | None =>
    let {promise, reject} = Utils.Promise.withResolvers()
    promise->RunWaits.ignoreRejection
    let abort = {promise, reject}->Null.make
    loop.abort = abort
    // All its branches asked for what they need before the event loop turns.
    NodeJs.setImmediate(() =>
      if loop.abort === abort {
        loop->abortNow
      }
    )
    promise
  }

let writtenIn = ({writes}: run, cell) =>
  switch writes->Null.toOption {
  | Some(writes) => writes->Map.get(cell)
  | None => None
  }

let write = (run: run, cell, row) =>
  switch run.writes->Null.toOption {
  | Some(writes) => writes->Map.set(cell, row)
  | None =>
    let writes = Map.make()
    writes->Map.set(cell, row)
    run.writes = writes->Null.make
  }

let read = (loop: t, run: run, cell, ~matching: option<array<cell>>=?) => {
  run.readsCount = run.readsCount + 1 + matching->Option.mapOr(0, Array.length)
  if run.isInOrder {
    loop.reads->Array.push(cell)->ignore
  } else if !run.isPreload {
    loop->goOnTellingOf(run)
    loop->pushRead(cell, ~matching?)
  }
}

let readOutput = (loop: t, run: run, call) => {
  call.usedAt = Math.max(call.usedAt, run.event.position)
  if run.isInOrder {
    switch run.outputsUsed->Null.toOption {
    | Some(calls) => calls->Array.push(call)->ignore
    | None => run.outputsUsed = [call]->Null.make
    }
  } else if !run.isPreload {
    loop->goOnTellingOf(run)
    loop->pushCall(ReadsOutput, call)
  }
}

let isForOutput = askedFor =>
  switch askedFor {
  | OutputOf(_) => true
  | Cell(_) => false
  }

let isOutput = found =>
  switch found {
  | Outcome(Ok(_)) => true
  | Outcome(Error(_)) | Row(_) | Matching(_) => false
  }

// Answers what the run asked for first, once all it waits for is there. What its branches ask
// for then belongs to the next round.
let rec answerRound = (loop: t, run: run) => {
  let lacks = isOf =>
    run.asked->Array.some(({askedFor, answered, isAlone}) =>
      answered === None && !isAlone && askedFor->isOf
    )
  let lacksRow = lacks(askedFor => !(askedFor->isForOutput))
  let lacksOutput = lacks(isForOutput)
  // Rows wait for no effect: it may take long, or never end.
  let mayGo = ({askedFor, answered, isAlone}: asked) =>
    answered !== None &&
      (isAlone || (!lacksRow && !(lacksOutput && (run.holdsForOutputs || askedFor->isForOutput))))
  switch run.asked->Array.find(mayGo) {
  | Some({inRound}) =>
    let isNext = (asked: asked) => asked.inRound === inRound && asked->mayGo
    let {asked} = run
    run.asked = asked->Array.filter(asked => !isNext(asked))
    run.round = Math.Int.max(run.round, inRound + 1)
    asked->Array.forEach(({askedFor, isOwnWrite, answered, answer} as asked) =>
      if isNext(asked) {
        let found = answered->Option.getUnsafe
        switch askedFor {
        | Cell(cell) if !isOwnWrite =>
          switch found {
          | Matching(matching) => loop->read(run, cell, ~matching)
          | Row(_) => loop->read(run, cell)
          | Outcome(_) => ()
          }
        | OutputOf(call) if found->isOutput => loop->readOutput(run, call)
        | Cell(_) | OutputOf(_) => ()
        }
        answer(found)
      }
    )
    loop->answerNextRound(run)
  | None => ()
  }
}

and answerNextRound = (loop: t, run: run) =>
  if !run.isBurstWatched {
    run.isBurstWatched = true
    RunWaits.onMicrotasksOver(() =>
      RunScope.outside(() => {
        run.isBurstWatched = false
        loop->answerRound(run)
      })
    )
  }

type madeAsk = {ofRound: int, asksBefore: int}

let makeAsk = (run: run) => {
  if !run.isRoundOpen {
    run.isRoundOpen = true
    RunWaits.resolved
    ->Promise.thenResolve(() => {
      run.isRoundOpen = false
      run.round = run.round + 1
    })
    ->ignore
  }
  let {round, asksMade} = run
  run.asksMade = asksMade + 1
  {ofRound: round, asksBefore: asksMade}
}

let waitFor = (
  loop: t,
  run: run,
  askedFor: askedFor,
  ~ask as {ofRound: inRound, asksBefore}: madeAsk=run->makeAsk,
  ~isOwnWrite,
  ~answered,
  ~answer,
) => {
  if !run.isBurstWatched && loop.current->Null.toOption !== Some(run) {
    run.holdsForOutputs = false
  }
  let isAlone = run.event.isStuck && askedFor->isForOutput
  let asked: asked = {
    askedFor,
    inRound,
    asksBefore,
    isOwnWrite,
    askedIn: loop.handOvers,
    answered,
    answer,
    isAlone,
  }
  run.asked = switch run.asked->Array.findIndex(other => other.asksBefore > asksBefore) {
  | -1 => run.asked->Array.concat([asked])
  | later => run.asked->Array.toSpliced(~start=later, ~remove=0, ~insert=[asked])
  }
  loop->answerNextRound(run)
}

// The event may need a preload run to have it at hand.
let noteWait = (run: run) => {
  run.hasWaited = true
  run.event.handler.eventsSinceMiss = 0
}

// What other branches of the run wait for comes first.
let isHeldUp = ({asked}: run, ~byOutputs) =>
  asked->Array.some(({isAlone, askedFor, answered}) =>
    !isAlone && (byOutputs || answered !== None || !(askedFor->isForOutput))
  )

let toPromise = answer =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => Promise.reject(exn->Utils.prettifyExn)
  }

let check = (loop: t, writes) =>
  writes->Map.forEachWithKey((row, cell: cell) => {
    if cell.number === None {
      cell->idText->ignore
    }
    if loop.checksRows {
      let {table: {entityConfig}} = cell
      let writers = loop.entityWriters(entityConfig.index)
      loop->discard([
        loop->stageWritten({
          writtenEntity: entityConfig,
          writers,
          writtenCells: [cell],
          left: [row],
        }),
      ])
    }
  })

// Has what the run left of each row noted once it counts, where somebody wants to know.
let recordWrites = (loop: t, run: run, writes) => {
  let {hostState} = loop.runtime.params
  if hostState->HostState.onStaged !== None {
    let {subject} = run.event
    run->onStored(() =>
      writes->Map.forEachWithKey((row, {table: {entityConfig, scope}, id, key}: cell) =>
        hostState->InMemoryStore.recordChange(
          ~entityConfig,
          ~scope,
          ~chainId=subject->chainIdOf,
          ~block=subject->blockOf,
          ~entityId=id,
          ~key,
          row,
        )
      )
    )
  }
}

let keepWritten = (loop: t, run: run) =>
  switch run.writes->Null.toOption {
  | None => ()
  | Some(writes) =>
    run.writes = Null.null
    loop->check(writes)
    loop->recordWrites(run, writes)
    writes->Map.forEachWithKey((row, cell) => {
      cell->putRow(row, ~leftAt=run.event.position)
      loop->pushWritten(cell, row)
    })
  }

// Notes the time the run took until it was over or left behind.
let recordSeconds = (loop: t, {event: {handler: {stat}}, isAtTurn, isPreload, startedAt}: run) =>
  stat->Option.forEach(stat => {
    let to = loop->clock->Clock.readTimeRef
    isAtTurn && !isPreload
      ? stat->HostState.recordHandlerDuration(~duration=Clock.secondsBetween(~from=startedAt, ~to))
      : stat->HostState.recordPreload(~from=startedAt, ~to)
  })

let awaitingRuns = (loop: t) => {
  loop.awaiting = loop.awaiting->Array.filter(({status}) => status === Running)
  loop.awaiting
}

// The runs that find out what later events need go by what this one wrote so far.
let leaveExpected = (loop: t, {writes, event: {position}}: run) =>
  writes
  ->Null.toOption
  ->Option.forEach(writes =>
    writes->Map.forEachWithKey((row, cell) =>
      switch loop.expectedRows->Map.get(cell) {
      | Some((_, leftAt)) if leftAt > position => ()
      | _ => loop.expectedRows->Map.set(cell, (row, position))
      }
    )
  )

// Unless its event was handled since.
let expectedBy = (loop: t, {isPreload, event: {position}}: run, cell) =>
  if isPreload {
    switch loop.expectedRows->Map.get(cell) {
    | Some((row, leftAt)) if leftAt < position && leftAt >= loop.nextFresh => Some(row)
    | _ => None
    }
  } else {
    None
  }

// The run asked for all it can without an answer.
let endBurst = (loop: t, run: run) => {
  run.isBurstWatched = false
  switch run.status {
  | Running if run.isPreload || (run.isInOrder && run.awaitsAnswers) =>
    if run.isPreload {
      loop->leaveExpected(run)
    }
    if run.hasReadTooMuch {
      run.status = Aborted
      loop->recordSeconds(run)
    } else {
      run.goesOnByItself = true
    }
  | Running if run.hasMissed || run.hasReadTooMuch =>
    loop->goOnTellingOf(run)

    // Its event is likely to leave the same once it has all, so the ones after it go by that.
    if run.hasMissed {
      try loop->keepWritten(run) catch {
      // Whether a row can be stored is up to the run that counts.
      | _ => ()
      }
    }
    loop->push(run.hasMissed ? IsAborted : ReadsTooMuch, 0.)
    loop->isIrregular
    run.status = Aborted
    run.writes = Null.null
    loop->recordSeconds(run)
  | Running if !run.goesOnByItself =>
    run.goesOnByItself = true
    loop->leaveOrder(run)
    loop->goOnTellingOf(run)
    loop->isIrregular
    loop->push(GoesOnByItself, 0.)
  | _ => ()
  }
}

let wake = (loop: t, ~turn) =>
  if loop.isIdle {
    loop.isIdle = false
    let isFrontRunning = switch loop.events->Array.get(0) {
    | Some({run}) => run->Null.toOption->Option.mapOr(false, ({status}) => status === Running)
    | None => false
    }
    if loop.batch !== None && (loop->readsIsPreload ? isFrontRunning : loop.isFrontWaiting) {
      loop.secondsWaited = loop.secondsWaited +. loop->clock->Clock.secondsSince(loop.idleSince)
    }
    RunWaits.onMicrotasksOver(() => RunScope.outside(() => turn(loop)))
  }

let failBatch = (loop: t, exn) =>
  switch loop.batch {
  | None => ()
  | Some({reject}) =>
    loop.batch = None
    // The lines of the event at the front may tell what led to it.
    switch loop.events->Array.get(0) {
    | Some({run}) => run->Null.toOption->Option.forEach(printHeldLines)
    | None => ()
    }
    reject(exn)
  }

let stopWatching = (loop: t) =>
  switch loop.stuckTimer->Null.toOption {
  | Some(timer) =>
    (loop->clock).clearTimeout(timer)
    loop.stuckTimer = Null.null
  | None => ()
  }

let startStretch = (loop: t, ~from) =>
  loop.stretch = {from, changed: [], used: Map.make()}->Null.make

let isLastOfBlock = (loop: t, {subject, position}: event) =>
  switch loop.events->Array.get((position -. loop.front)->Float.toInt + 1) {
  | Some({subject: next}) =>
    next->blockOf !== subject->blockOf || next->chainIdOf !== subject->chainIdOf
  | None => true
  }

// Of a run in order.
let addToStretch = (loop: t, {writes, event} as run: run, stretch) => {
  let {position} = event
  switch writes->Null.toOption {
  | None => ()
  | Some(writes) =>
    loop->check(writes)
    loop->recordWrites(run, writes)
    run.writes = Null.null
    writes->Map.forEachWithKey((row, cell) => {
      if cell.leftAt < stretch.from {
        stretch.changed->Array.push(cell)->ignore
      }
      cell->putRow(row, ~leftAt=position)
    })
  }
  run.outputsUsed
  ->Null.toOption
  ->Option.forEach(calls =>
    calls->Array.forEach(call =>
      if !call.isStored && !(stretch.used->Map.has(call)) {
        stretch.used->Map.set(call, position)
      }
    )
  )
  if (
    // Handlers of other chains' `onRollback` may go on.
    !(loop->isAfterRollback) &&
    (event.isLastOfChunk || (loop.keepsBlocks && loop->isLastOfBlock(event)))
  ) {
    loop->tellOfStretch(~end=position +. 1.)
  }
}

let invoke = ({runtime, context}: t, subject: HandlerRun.subject) =>
  switch subject {
  | Item(item) => runtime->HandlerRuntime.invokeHandler(~context, item)
  | Rollback({handler, rollback}) => handler({rollback, context})
  }

// Of a run nothing aborts, once every event before its own is over.
let tellOfFailure = (loop: t) =>
  switch loop->eventAt(loop->ranUntil)->Option.flatMap(({run}) => run->Null.toOption) {
  | Some({status: Failed(_), isInOrder: true, awaitsAnswers: true} as run) =>
    loop->leaveOrder(run)
    loop->push(Fails, 0.)
    loop.logOf = -1.
  | _ => ()
  }

let waitsForRowsAlone = (asked: array<asked>) => {
  let waiting = asked->Array.filter(({answered}) => answered === None)
  waiting->Utils.Array.notEmpty && waiting->Array.every(({askedFor}) => !(askedFor->isForOutput))
}

type nextToStart = {position: float, isPreload: bool}

// Of handlers that read `context.isPreload`: the run that counts, once the one of the event
// before is over, or the next that finds out what an event needs.
let nextAfterPreloads = (loop: t) => {
  let {nextFresh, nextPreload, front, mayStartUntil} = loop
  let end = front +. loop.events->Array.length->Int.toFloat
  let fresh = loop->eventAt(nextFresh)
  // One of a later batch may yet have to run again.
  let isOfBatch = loop.batch->Option.mapOr(false, ({end}) => nextFresh < end)
  let mayCount =
    isOfBatch &&
    switch fresh {
    | Some({subject: Rollback(_)}) => !(loop->waitsForRollback(nextFresh))
    | Some({subject: Item(_)}) | None => loop->ranUntil === nextFresh
    }
  switch fresh {
  // Rust is yet to tell which events are stored.
  | _ if mayStartUntil < front => None
  | Some(event) if mayCount && event->needsPreload => Some({position: nextFresh, isPreload: true})
  | _ =>
    switch fresh->Option.flatMap(({run}) => run->Null.toOption) {
    // A handler that tells preload runs apart may count on one being over.
    | Some({status: Running, toldIsPreload: true}) => None
    // The one that counts would wait for the same rows, though maybe not for the same effects.
    | Some({status: Running, asked, event: {isStuck: false}}) if asked->waitsForRowsAlone => None
    // Nor before the effects it called are.
    | Some({lookedUpIn}) if lookedUpIn >= loop.heardOf => None
    | _ if mayCount && nextFresh < end => Some({position: nextFresh, isPreload: false})
    | _ => None
    }->Option.orElse({
      let next = ref(Math.max(nextPreload, nextFresh))
      while (
        next.contents < end && !(loop->eventAt(next.contents)->Option.mapOr(false, needsPreload))
      ) {
        next := next.contents +. 1.
      }
      loop.nextPreload = next.contents
      next.contents < end &&
      next.contents <= mayStartUntil &&
      !(loop->waitsForRollback(next.contents))
        ? Some({position: next.contents, isPreload: true})
        : None
    })
  }
}

// Those run early may have to run again, so only so many do.
let nextInOrder = (loop: t) => {
  let {nextFresh, eventsPerProbe} = loop
  let end = loop.front +. loop.events->Array.length->Int.toFloat
  if nextFresh >= end {
    None
  } else if loop.stretch !== Null.null {
    Some(nextFresh)
  } else {
    let probe = Math.ceil(nextFresh /. eventsPerProbe) *. eventsPerProbe
    // The front waits for nobody.
    let next = probe < end && nextFresh > loop.front ? probe : nextFresh
    next <= loop.mayStartUntil && !(loop->waitsForRollback(next)) ? Some(next) : None
  }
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
  if loop.runtime.params.hostState->HostState.isStopped {
    loop->failBatch(HostState.stoppedWhileReading())
  } else if Clock.secondsBetween(~from=loop.turnedAt, ~to=now) >= maxSecondsWithoutTurn {
    // Rust can do nothing about part of a stretch, but calls wait for others.
    if loop.stretch === Null.null || loop.callsOver->Utils.Array.notEmpty || loop->readsIsPreload {
      loop->handOver
    }
    NodeJs.setImmediate(() => loop->turn)
  } else {
    switch loop.told->Array.get(0) {
    | Some(told) => loop->goOnWith(told, ~now)
    | None if loop->readsIsPreload =>
      switch loop->nextAfterPreloads {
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
      switch loop->nextInOrder {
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
  loop->tellOfFailure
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
        ~label=RunLoop.stuckLabel,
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

// Rust forgot what runs wait for.
and askAgain = (loop: t) =>
  loop
  ->awaitingRuns
  ->Array.forEach(run =>
    run.asked->Array.forEach(asked =>
      switch asked {
      | {askedFor: Cell(cell), answered: None} =>
        loop->tellWhoAsks(run)
        loop->pushCell(AsksFor, cell)
        asked.askedIn = loop.handOvers
      | {askedFor: OutputOf(call), answered: None} =>
        loop->tellWhoAsks(run)
        loop->pushCall(AsksForOutput, call)
      | _ => ()
      }
    )
  )

and introduceCells = (
  loop: t,
  {introducedNumbers, introducedTables, introducedIds, filters}: Runtime.runHandlers,
) => {
  let introduce = (numbers, tables, at, cellIn) => {
    let table = loop.tables->Array.getUnsafe(tables->TypedArray.get(at)->Option.getUnsafe)
    let number = numbers->TypedArray.get(at)->Option.getUnsafe
    table
    ->cellIn
    ->Option.forEach((cell: cell) => {
      cell.number = Some(number)
      loop.cellsByNumber->Map.set(number, cell)
    })
  }
  introducedIds->Array.forEachWithIndex((id, at) =>
    introduce(introducedNumbers, introducedTables, at, table => Some(
      table->cellOf(id->S.parseOrThrow(table.entityConfig.table->Table.getIdSchema)),
    ))
  )
  // One nothing here waits for is gone.
  filters.introducedTexts->Array.forEachWithIndex((text, at) =>
    introduce(filters.introducedNumbers, filters.introducedTables, at, table =>
      table.filters->Map.get(text)
    )
  )
}

// Calls `take` with the cell and the row told at that place.
and takeRow = (loop: t, {rowNumbers, rows}: Runtime.runHandlers, at, take) => {
  let cell =
    loop.cellsByNumber
    ->Map.get(rowNumbers->TypedArray.get(at)->Option.getUnsafe)
    ->Option.getOrThrow(~message="Internal error: Rust sent a row under a number it never told.")
  take(
    cell,
    switch rows->Array.getUnsafe(at)->Null.toOption {
    | Some(values) => cell.table.toEntity(values)->Null.make
    | None => Null.null
    },
  )
}

// The cells of rows Rust names, from one place to another.
and cellsTold = (loop: t, {filters: {rows}}: Runtime.runHandlers, ~from, ~end) => {
  let cells = []
  for at in from to end - 1 {
    loop.cellsByNumber
    ->Map.get(rows->TypedArray.get(at)->Option.getUnsafe)
    ->Option.forEach(cell => cells->Array.push(cell)->ignore)
  }
  cells
}

// Has the filter at hand from now on if that is of use, told at that place for the event at
// `position`.
and learnFrom = (
  loop: t,
  {handOvers, filters: {rowEnds}} as message: Runtime.runHandlers,
  cell: cell,
  filter: filter,
  ~at,
  ~position,
  ~matching,
) => {
  let isShared = filter.toldTo !== 0. && filter.toldTo !== position
  filter.toldTo = position

  // Each row is compared with any that names no values, and a handler may filter by
  // another range for each event.
  if !filter.isKnown && (isShared || filter.parsed->KnownFilters.valuesNamed !== None) {
    let since = loop.leftSince->Array.filter(({leftIn}) => leftIn >= handOvers)
    let endAt = place => rowEnds->TypedArray.get(place)->Option.getUnsafe
    let later = loop->cellsTold(message, ~from=endAt(2 * at), ~end=endAt(2 * at + 1))
    if !(since->Array.some(({isAnyLost}) => isAnyLost)) {
      let left =
        since->Array.flatMap(left => left->KnownFilters.mayMatch(cell.table, filter.parsed))
      cell->learnFilter(filter, ~mayMatch=[matching, later, left]->Array.flat)
    }
  }
}

// Tells the run which rows match the filters told at those places.
and takeFilters = (
  loop: t,
  run: run,
  {filters: {numbers, rowEnds}} as message: Runtime.runHandlers,
  ~from,
  ~end,
) =>
  for at in from to end - 1 {
    let endAt = place => place < 0 ? 0 : rowEnds->TypedArray.get(place)->Option.getUnsafe
    let matching = loop->cellsTold(message, ~from=endAt(2 * at - 1), ~end=endAt(2 * at))
    switch loop.cellsByNumber->Map.get(numbers->TypedArray.get(at)->Option.getUnsafe) {
    | Some({filter} as cell) =>
      let ownFilters = switch run.ownFilters->Null.toOption {
      | Some(ownFilters) => ownFilters
      | None =>
        let ownFilters = Map.make()
        run.ownFilters = ownFilters->Null.make
        ownFilters
      }
      ownFilters->Map.set(cell, matching)
      filter
      ->Null.toOption
      ->Option.forEach(filter =>
        loop->learnFrom(message, cell, filter, ~at, ~position=run.event.position, ~matching)
      )
    // It let go of the filter, and asks again.
    | None => ()
    }
  }

// Before the turn of its event a run may have asked for it by what a row held then.
and refuse = (loop: t, run, cell, {message, reason}: Runtime.refusal) => {
  let {position} = run.event
  let isForGood = switch loop.batch {
  | _ if !run.isPreload => true
  | Some({end}) => position < end && position === loop.nextFresh && loop->ranUntil === position
  | None => false
  }
  let reason = Utils.Error.make(isForGood ? reason : earlyRefusalMessage)
  run.asked->Array.forEach(asked =>
    switch asked {
    | {askedFor: Cell(other), answered: None} if other === cell =>
      asked.answered = Some(Outcome(Error(reason)))
      if isForGood {
        run.refusedRead = Some(Persistence.StorageError({message, reason}))
      }
    | _ => ()
    }
  )
}

// What was looked up. Rows are put at hand, unless some event left them since.
and takeLookups = (
  loop: t,
  {
    handOvers,
    rowNumbers,
    filters: {numbers, rowEnds},
    refusedLookups,
  } as message: Runtime.runHandlers,
) =>
  if handOvers > loop.forgottenIn {
    for at in 0 to rowNumbers->TypedArray.length - 1 {
      loop->takeRow(message, at, (cell, row) =>
        if !cell.isAtHand {
          cell->putRow(row, ~leftAt=0.)
          loop->noteLeft(cell)
        }
      )
    }
    if numbers->TypedArray.length > 0 {
      // What they left is known to those that match.
      loop->tellOfStretch(~end=loop->ranUntil)
    }
    let runs = loop->awaitingRuns
    for at in 0 to numbers->TypedArray.length - 1 {
      let endAt = place => place < 0 ? 0 : rowEnds->TypedArray.get(place)->Option.getUnsafe
      let matching = loop->cellsTold(message, ~from=endAt(2 * at - 1), ~end=endAt(2 * at))
      switch loop.cellsByNumber->Map.get(numbers->TypedArray.get(at)->Option.getUnsafe) {
      | Some({filter} as cell) =>
        runs->Array.forEach(({event: {position}} as run) =>
          run.asked->Array.forEach(asked =>
            if (
              asked.answered === None &&
              asked.askedIn < handOvers &&
              switch asked.askedFor {
              | Cell(other) => other === cell
              | OutputOf(_) => false
              }
            ) {
              asked.answered = Some(Matching(matching))
              filter
              ->Null.toOption
              ->Option.forEach(
                filter => loop->learnFrom(message, cell, filter, ~at, ~position, ~matching),
              )
            }
          )
        )
      | None => ()
      }
    }
    refusedLookups->Array.forEach(({number, refusal}) =>
      loop.cellsByNumber
      ->Map.get(number)
      ->Option.forEach(cell => runs->Array.forEach(run => loop->refuse(run, cell, refusal)))
    )
    runs->Array.forEach(run => {
      run.asked->Array.forEach(asked =>
        switch asked {
        | {askedFor: Cell({filter, isAtHand: true, row}), answered: None} if filter === Null.null =>
          asked.answered = Some(Row(row))
        | _ => ()
        }
      )
      loop->answerRound(run)
    })
  }

and takeAnswers = (
  loop: t,
  {positions, rowEnds, rowNumbers, filters: {numbers, runEnds}} as message: Runtime.runHandlers,
) => {
  let endOf = ends =>
    switch positions->TypedArray.length {
    | 0 => 0
    | runs => ends->TypedArray.get(runs - 1)->Option.getUnsafe
    }
  let from = endOf(rowEnds)
  let filtersFrom = endOf(runEnds)
  switch loop->awaitingRuns->Array.get(0) {
  | _ if loop->readsIsPreload => loop->takeLookups(message)
  | Some(run) if from < rowNumbers->TypedArray.length || filtersFrom < numbers->TypedArray.length =>
    for at in from to rowNumbers->TypedArray.length - 1 {
      loop->takeRow(message, at, (cell, row) => {
        run.ownRows->Null.toOption->Option.forEach(ownRows => ownRows->Map.set(cell, row))
        run.asked
        ->Array.find(({askedFor, answered}) =>
          answered === None &&
            switch askedFor {
            | Cell(asked) => asked === cell
            | OutputOf(_) => false
            }
        )
        ->Option.forEach(asked => asked.answered = Some(Row(row)))
      })
    }
    loop->takeFilters(run, message, ~from=filtersFrom, ~end=numbers->TypedArray.length)
    run.asked->Array.forEach(asked =>
      if asked.answered === None {
        asked.answered = switch (asked.askedFor, run.ownFilters->Null.toOption) {
        | (Cell(cell), Some(ownFilters)) =>
          ownFilters->Map.get(cell)->Option.map(cells => Matching(cells))
        | _ => None
        }
      }
    )
    loop->answerRound(run)
  | _ => ()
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
    hostState: loop.runtime.params.hostState,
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
        cell->putRow(row, ~leftAt=0.)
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
  switch RunScope.enter(PlannedHandler(run), invoke, loop, event.subject) {
  | handled =>
    handled->RunLoop.onOutcome(
      () => loop->end(run, Over),
      exn => loop->end(run, Failed(exn->Utils.prettifyExn)),
    )
  | exception exn =>
    RunWaits.resolved
    ->Promise.thenResolve(() => loop->end(run, Failed(exn->Utils.prettifyExn)))
    ->ignore
  }
  if !loop.isTickAsked {
    loop.isTickAsked = true
    // By way of a microtask: a tick asked for in a tick comes before the microtasks do.
    RunWaits.resolved
    ->Promise.thenResolve(() =>
      RunWaits.onMicrotasksOver(() => {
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
    | Failed(exn) if exn->PreloadAbort.is => Failed(Utils.Error.make(RunLoop.keptPromiseMessage))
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
    loop.runtime.params.readsIsPreload = true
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

// Asking Rust for a row takes about as long as a short handler. Runs do where it had so large
// a share lately of those not at hand here, and otherwise one time in so many, to tell when
// that changes.
let foundShareWorthAsking = 0.1

let readsPerTrial = 16

// How much one row counts in that share.
let foundShareWeight = 0.02

// Puts the row at hand if it is in memory, as the last event stored left it.
let findInRust = (loop: t, run: run, cell: cell) => {
  let {table} = cell
  let {entityConfig, scope, toEntity} = table
  let row = switch loop.runtime.params.hostState
  ->HostState.runtime
  ->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=cell->idText,
  ) {
  | Undefined => None
  | Null => Some(Null.null)
  | Value(values) => Some(toEntity(values)->Null.make)
  }
  table.foundShare =
    table.foundShare +. ((row === None ? 0. : 1.) -. table.foundShare) *. foundShareWeight
  switch row {
  | Some(row) =>
    if !run.isInOrder && !run.isPreload {
      loop->goOnTellingOf(run)
    }
    loop->pushCell(Finds, cell)
    cell->putRow(row, ~leftAt=0.)
  | None => ()
  }
  row
}

// The row the run has without a wait.
let find = (loop: t, run: run, cell: cell) =>
  switch run.ownRows->Null.toOption {
  | Some(ownRows) =>
    switch ownRows->Map.get(cell) {
    // Every event before it is stored, and none after it.
    | None =>
      let row = loop->findInRust(run, cell)
      row->Option.forEach(row => ownRows->Map.set(cell, row))
      row
    | found => found
    }
  | None if cell.isAtHand => Some(cell.row)
  | None if run.isPreload || run.awaitsAnswers =>
    loop.front >= loop.forgottenUntil ? loop->findInRust(run, cell) : None
  // Without the row its stretch is over.
  | None if run.isInOrder => loop->findInRust(run, cell)
  | None =>
    let {table} = cell
    table.readsNotAtHand = table.readsNotAtHand + 1
    if table.foundShare >= foundShareWorthAsking || mod(table.readsNotAtHand, readsPerTrial) === 0 {
      loop->findInRust(run, cell)
    } else {
      None
    }
  }

// The event runs again once what the run asked for is there.
let missed = (loop: t, run: run) => {
  run.hasMissed = true
  if run.goesOnByItself && !run.isBurstWatched {
    run.isBurstWatched = true
    RunWaits.onMicrotasksOver(() =>
      RunScope.outside(() => {
        loop->endBurst(run)
        loop->wake(~turn)
      })
    )
  }
}

let miss = (loop: t, run: run, cell) => {
  loop->leaveOrder(run)
  loop->goOnTellingOf(run)
  loop->pushCell(AsksFor, cell)
  loop->missed(run)
}

// A run in order sees rows that were together.
let hasReadTooMuch = (run: run) =>
  run.readsCount > maxReads && run.ownRows === Null.null && !run.isInOrder

// The row as the run finds it. `answer` makes it what the handler asked for.
let rec ask = (loop: t, run: run, cell: cell, ~answer: (run, row) => result<unknown, exn>): promise<
  unknown,
> => {
  let written = switch run->writtenIn(cell) {
  | None => loop->expectedBy(run, cell)
  | written => written
  }
  switch written === None ? loop->find(run, cell) : written {
  | exception exn => toPromise(Error(exn))
  | _ if run.status !== Running => loop->makeAbort(run)
  // What other branches of it wait for comes first.
  | Some(row) if !(run->isHeldUp(~byOutputs=run.holdsForOutputs)) =>
    if written === None {
      loop->read(run, cell)
    }
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      loop->makeAbort(run)
    } else {
      toPromise(run->answer(row))
    }
  | found =>
    switch cell.number === None ? cell->idText : "" {
    | exception exn => toPromise(Error(exn))
    | _ if run.awaitsAnswers =>
      if found === None {
        run->noteWait
        run.hasWaitedForRows = true
        loop->tellWhoAsks(run)
        loop->pushCell(AsksFor, cell)
        loop->wake(~turn)
      }
      let row = Promise.make((resolve, reject) =>
        loop->waitFor(
          run,
          Cell(cell),
          ~isOwnWrite=written !== None,
          ~answered=found->Option.map(row => Row(row)),
          ~answer=found =>
            switch found {
            | Row(row) =>
              switch run->answer(row) {
              | Ok(value) => resolve(value)
              | Error(exn) => reject(exn->Utils.prettifyExn)
              }
            | Outcome(Error(exn)) => reject(exn)
            | Matching(_) | Outcome(Ok(_)) => ()
            },
        )
      )
      LazyPromise.make(~ask=run, ~answer=(run, _) =>
        switch RunScope.currentPlannedRun() {
        | Some({status: Running} as asker) if asker !== run =>
          loop->ask(asker, cell.table->cellOf(cell.id), ~answer)
        | _ => row
        }
      )
    | _ =>
      loop->miss(run, cell)
      // One kept outside the handler: a run that awaits what another was given asks for
      // itself.
      LazyPromise.make(~ask=run, ~answer=(run, _) =>
        switch RunScope.currentPlannedRun() {
        | Some({status: Running} as asker) if asker !== run =>
          loop->ask(asker, cell.table->cellOf(cell.id), ~answer)
        | _ => loop->makeAbort(run)
        }
      )
    }
  }
}

// --- By filters. ---

// The rows a run finds that match, and those of them that aren't at hand. None where nobody
// told which match.
let findWhere = (loop: t, run: run, cell: cell, {isKnown, matching}: filter) =>
  switch run.ownFilters->Null.toOption->Option.flatMap(own => own->Map.get(cell)) {
  | Some(cells) => Some((cells, cells->Array.filter(cell => loop->find(run, cell) === None)))
  | None if isKnown && run.ownRows === Null.null => Some((matching->Set.toArray, []))
  | None => None
  }

// What the handler gets: those rows as the run finds them, but for what it wrote itself before
// it asked.
let rowsWhere = (run: run, {matches}: filter, cells: array<cell>, ~table, ~written) => {
  let rows = []
  let take = (row: row) =>
    switch row->Null.toOption {
    // Rust goes by the values as storage takes them, and leaves out what text can't hold.
    | Some(entity) if matches(entity) => rows->Array.push(entity)->ignore
    | _ => ()
    }
  let written = written->Null.toOption
  cells->Array.forEach(cell =>
    if !(written->Option.mapOr(false, written => written->Map.has(cell))) {
      take(
        switch run.ownRows->Null.toOption->Option.flatMap(rows => rows->Map.get(cell)) {
        | Some(row) => row
        | None => cell.row
        },
      )
    }
  )
  written->Option.forEach(written =>
    written->Map.forEachWithKey((row, cell) =>
      if cell.table === table {
        take(row)
      }
    )
  )
  rows
}

let rec askWhere = (loop: t, run: run, cell: cell, filter: filter): promise<
  array<Internal.entity>,
> => {
  let {table} = cell
  switch loop->findWhere(run, cell, filter) {
  | _ if run.status !== Running => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some((matching, [])) if !(run->isHeldUp(~byOutputs=run.holdsForOutputs)) =>
    loop->read(run, cell, ~matching)
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
    } else {
      Promise.resolve(run->rowsWhere(filter, matching, ~table, ~written=run.writes))
    }
  | found if run.awaitsAnswers =>
    if found === None {
      run->noteWait
      run.hasWaitedForRows = true
      loop->tellWhoAsks(run)
      loop->pushCell(AsksFor, cell)
      loop->wake(~turn)
    }
    let written =
      run.writes
      ->Null.toOption
      ->Option.map(written => written->Map.entries->Map.fromIterator)
      ->Null.fromOption
    let rows = Promise.make((resolve, reject) =>
      loop->waitFor(
        run,
        Cell(cell),
        ~isOwnWrite=false,
        ~answered=found->Option.map(((matching, _)) => Matching(matching)),
        ~answer=found =>
          switch found {
          | Matching(matching) => resolve(run->rowsWhere(filter, matching, ~table, ~written))
          | Outcome(Error(exn)) => reject(exn)
          | Row(_) | Outcome(Ok(_)) => ()
          },
      )
    )
    LazyPromise.make(~ask=run, ~answer=(run, _) =>
      switch RunScope.currentPlannedRun() {
      | Some({status: Running} as asker) if asker !== run =>
        let cell = loop->filterOf(table, filter.parsed)
        loop->askWhere(asker, cell, cell.filter->Null.getUnsafe)
      | _ => rows
      }
    )
  | found =>
    switch found {
    | Some((_, missing)) if missing->Utils.Array.notEmpty =>
      missing->Array.forEach(cell => loop->miss(run, cell))
    | Some(_) | None => loop->miss(run, cell)
    }
    LazyPromise.make(~ask=run, ~answer=(run, _) =>
      switch RunScope.currentPlannedRun() {
      | Some({status: Running} as asker) if asker !== run =>
        let cell = loop->filterOf(table, filter.parsed)
        loop->askWhere(asker, cell, cell.filter->Null.getUnsafe)
      | _ => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
      }
    )
  }
}

let make = (runtime: HandlerRuntime.t): t => {
  let {hostState} = runtime.params
  let now = hostState->HostState.clock->Clock.readTimeRef
  let layouts = hostState->HostState.runtime->StorageClient.layouts
  {
    runtime,
    context: runtime.handlerContext,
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
    heardOf: 0,
    forgottenUntil: 0.,
    expectedRows: Map.make(),
    foundIsPreload: false,
    handlers: Map.make(),
    eventsPerProbe: 1.,
    stretch: Null.null,
    reads: [],
    irregularIn: -1,
    keepsBlocks: runtime.params.config.userEntities->Array.some(({storage}) => storage.clickhouse),
    checksRows: false,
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
