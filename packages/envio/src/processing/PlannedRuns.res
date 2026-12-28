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

// The event at the front is stuck: what its handler printed is shown.
let millisUntilStuck = 5_000

// Most runs await nothing.
let noneAsked = []

let makeAbort = (loop: t, run: run) =>
  switch loop.abort->Null.toOption {
  // One that tries until it works would never end.
  | _ if run.refusals > maxRefusals => Promise.make((_, _) => ())
  | Some({promise}) => promise
  | None =>
    let {promise, reject} = Utils.Promise.withResolvers()
    promise->RunWaits.ignoreRejection
    loop.abort = {promise, reject}->Null.make
    // All its branches asked for what they need before the event loop turns.
    NodeJs.setImmediate(() => {
      loop.abort = Null.null
      reject(PreloadAbort.error)
    })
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
  } else {
    loop->goOnTellingOf(run)
    loop->pushRead(cell, ~matching?)
  }
}

let readOutput = (loop: t, run: run, call) => {
  call.usedAt = Math.max(call.usedAt, run.event.position)
  if run.isInOrder {
    loop.outputsRead->Array.push(call)->ignore
  } else {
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
    answered !== None && (isAlone || (!lacksRow && !(lacksOutput && askedFor->isForOutput)))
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
          loop->read(
            run,
            cell,
            ~matching=?switch found {
            | Matching(cells) => Some(cells)
            | Row(_) | Outcome(_) => None
            },
          )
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

let waitFor = (loop: t, run: run, askedFor: askedFor, ~isOwnWrite, ~answered, ~answer) => {
  if !run.isRoundOpen {
    run.isRoundOpen = true
    RunWaits.resolved
    ->Promise.thenResolve(() => {
      run.isRoundOpen = false
      run.round = run.round + 1
    })
    ->ignore
  }
  let {round: inRound} = run
  let isAlone = run.event.isStuck && askedFor->isForOutput
  let asked: asked = {askedFor, inRound, isOwnWrite, answered, answer, isAlone}
  run.asked = switch run.asked->Array.findIndex(other => other.inRound > inRound) {
  | -1 => run.asked->Array.concat([asked])
  | later => run.asked->Array.toSpliced(~start=later, ~remove=0, ~insert=[asked])
  }
  loop->answerNextRound(run)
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

// The run asked for all it can without an answer.
let endBurst = (loop: t, run: run) => {
  run.isBurstWatched = false
  switch run.status {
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
    run.event.stat->Option.forEach(stat =>
      stat->HostState.recordPreload(~from=run.startedAt, ~to=loop->clock->Clock.readTimeRef)
    )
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
    if loop.batch !== None && loop.isFrontWaiting {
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
  loop.outputsRead->Array.forEach(call =>
    if !call.isStored && !(stretch.used->Map.has(call)) {
      stretch.used->Map.set(call, position)
    }
  )
  if event.isLastOfChunk || (loop.keepsBlocks && loop->isLastOfBlock(event)) {
    loop->tellOfStretch(~end=position +. 1.)
  }
}

let invoke = ({runtime, context}: t, subject: HandlerRun.subject) =>
  switch subject {
  | Item(item) => runtime->HandlerRuntime.invokeHandler(~context, item)
  | Rollback({handler, rollback}) => handler({rollback, context})
  }

// An onRollback handler is over before any other handler starts.
let isReportingRollback = ({events, nextFresh, front}: t) =>
  switch events->Array.get((nextFresh -. front)->Float.toInt - 1) {
  | Some({subject: Rollback(_), run}) =>
    switch run->Null.toOption {
    | Some({status: Over | Stored}) => false
    | _ => true
    }
  | Some({subject: Item(_)}) | None => false
  }

// Those run early may have to run again, so only so many do.
let nextToStart = (loop: t) => {
  let {nextFresh, eventsPerProbe} = loop
  let end = loop.front +. loop.events->Array.length->Int.toFloat
  if nextFresh >= end || loop->isReportingRollback {
    None
  } else if loop.stretch !== Null.null {
    Some(nextFresh)
  } else {
    let probe = Math.ceil(nextFresh /. eventsPerProbe) *. eventsPerProbe
    // The front waits for nobody.
    let next = probe < end && nextFresh > loop.front ? probe : nextFresh
    next <= loop.mayStartUntil ? Some(next) : None
  }
}

let rec turn = (loop: t) => {
  loop.turnedAt = loop->clock->Clock.readTimeRef
  loop->step
}

// Starts the next run, or waits.
and step = (loop: t) => {
  let now = loop->clock->Clock.readTimeRef
  if loop.runtime.params.hostState->HostState.isStopped {
    loop->failBatch(HostState.stoppedWhileReading())
  } else if Clock.secondsBetween(~from=loop.turnedAt, ~to=now) >= maxSecondsWithoutTurn {
    // Rust can do nothing about part of a stretch, but calls wait for others.
    if loop.stretch === Null.null || loop.callsOver->Utils.Array.notEmpty {
      loop->handOver
    }
    NodeJs.setImmediate(() => loop->turn)
  } else {
    switch (loop.told->Array.get(0), loop->nextToStart) {
    | (None, Some(position)) =>
      if position > loop.nextFresh {
        // Rust is to have those left out run first.
        loop->isIrregular
      }
      loop.nextFresh = position +. 1.
      loop->start(position, ~isFresh=true, ~startedAt=now)
    | (None, None) =>
      loop->tellOfStretch(~end=loop.nextFresh)
      loop->handOver
      loop.isIdle = true
      loop.idleSince = now
      loop->watchForStuck
    | (Some(told), _) => loop->goOnWith(told, ~now)
    }
  }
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
      loop->endStretch(~end=loop.nextFresh)
      loop->push(ForgetsRows, 0.)
      loop->forgetRows
    }
    loop->step
  }
}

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

// Tells the run which rows match the filters told at those places.
and takeFilters = (
  loop: t,
  run: run,
  {handOvers, filters: {numbers, rowEnds}} as message: Runtime.runHandlers,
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
      ->Option.forEach(filter => {
        let {position} = run.event
        let isShared = filter.toldTo !== 0. && filter.toldTo !== position
        filter.toldTo = position

        // Each row is compared with any that names no values, and a handler may filter by
        // another range for each event.
        if !filter.isKnown && (isShared || filter.parsed->KnownFilters.valuesNamed !== None) {
          let since = loop.leftSince->Array.filter(({leftIn}) => leftIn >= handOvers)
          let later = loop->cellsTold(message, ~from=endAt(2 * at), ~end=endAt(2 * at + 1))
          if !(since->Array.some(({isAnyLost}) => isAnyLost)) {
            let left =
              since->Array.flatMap(left => left->KnownFilters.mayMatch(cell.table, filter.parsed))
            cell->learnFilter(filter, ~mayMatch=[matching, later, left]->Array.flat)
          }
        }
      })
    // It let go of the filter, and asks again.
    | None => ()
    }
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
  switch loop.awaiting->Null.toOption {
  | Some({status: Running} as run)
    if from < rowNumbers->TypedArray.length || filtersFrom < numbers->TypedArray.length =>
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
  ~withRows: option<(Runtime.runHandlers, int)>=?,
  ~startedAt,
) => {
  let event =
    loop.events
    ->Array.get((position -. loop.front)->Float.toInt)
    ->Option.getOrThrow(~message="Internal error: Rust named an event that is stored.")
  switch event.run->Null.toOption {
  | Some(before) => before->drop
  | None => ()
  }
  if !isFresh {
    loop->endStretch(~end=loop.nextFresh)
  }
  let isInOrder = loop.stretch !== Null.null
  let run = {
    event,
    hostState: loop.runtime.params.hostState,
    status: Running,
    isInOrder,
    isAtTurn: isInOrder || position === loop.front,
    hasMissed: false,
    hasReadTooMuch: false,
    readsCount: 0,
    ownRows: hasOwnRows ? Map.make()->Null.make : Null.null,
    ownFilters: Null.null,
    awaitsAnswers,
    lacksOutput: false,
    asked: noneAsked,
    round: 0,
    isRoundOpen: false,
    goesOnByItself: false,
    isBurstWatched: false,
    writes: Null.null,
    onStored: Null.null,
    lines: Null.null,
    linesMade: 0,
    refusals: 0,
    startedAt,
  }
  event.run = run->Null.make
  if isInOrder {
    loop.reads->setLength(0)
    loop.outputsRead->setLength(0)
  } else {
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
    loop.awaiting = run->Null.make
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
  switch run.status {
  | Running if run.hasMissed || run.hasReadTooMuch => loop->endBurst(run)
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
    if run.status !== Over {
      loop->leaveOrder(run)
      loop->isIrregular
      loop->push(Fails, 0.)
    }
    run.event.stat->Option.forEach(stat => {
      let to = loop->clock->Clock.readTimeRef
      run.isAtTurn
        ? stat->HostState.recordHandlerDuration(
            ~duration=Clock.secondsBetween(~from=run.startedAt, ~to),
          )
        : stat->HostState.recordPreload(~from=run.startedAt, ~to)
    })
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
    if !run.isInOrder {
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
  let written = run->writtenIn(cell)
  switch written === None ? loop->find(run, cell) : written {
  | exception exn => toPromise(Error(exn))
  | _ if run.status !== Running => loop->makeAbort(run)
  // What other branches of it wait for comes first.
  | Some(row) if !(run->isHeldUp(~byOutputs=false)) =>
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
        loop->goOnTellingOf(run)
        loop->pushCell(AsksFor, cell)
        loop->wake(~turn)
      }
      Promise.make((resolve, reject) =>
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
            | Matching(_) | Outcome(_) => ()
            },
        )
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
    | Some(entity) => rows->Array.push(entity)->ignore
    | None => ()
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
      switch row->Null.toOption {
      | Some(entity) if cell.table === table && matches(entity) => take(row)
      | _ => ()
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
  | Some((matching, [])) if !(run->isHeldUp(~byOutputs=false)) =>
    loop->read(run, cell, ~matching)
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
    } else {
      Promise.resolve(run->rowsWhere(filter, matching, ~table, ~written=run.writes))
    }
  | found if run.awaitsAnswers =>
    if found === None {
      loop->goOnTellingOf(run)
      loop->pushCell(AsksFor, cell)
      loop->wake(~turn)
    }
    let written =
      run.writes
      ->Null.toOption
      ->Option.map(written => written->Map.entries->Map.fromIterator)
      ->Null.fromOption
    Promise.make((resolve, _) =>
      loop->waitFor(
        run,
        Cell(cell),
        ~isOwnWrite=false,
        ~answered=found->Option.map(((matching, _)) => Matching(matching)),
        ~answer=found =>
          switch found {
          | Matching(matching) => resolve(run->rowsWhere(filter, matching, ~table, ~written))
          | Row(_) | Outcome(_) => ()
          },
      )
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
    eventsPerProbe: 1.,
    stretch: Null.null,
    reads: [],
    outputsRead: [],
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
    awaiting: Null.null,
    abort: Null.null,
  }
}
