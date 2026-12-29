// What a run leaves as it ends or waits, and what is told of it.

open HandlerRun
open RunState
open RowsAtHand
open RunLog

let check = (loop: t, {event: {position}}: run, writes) =>
  writes->Map.forEachWithKey((row, cell: cell) => {
    if cell.number === None {
      cell->idText->ignore
    }
    if position < loop.checksRowsBefore {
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

// Tells who wants to know what the run left of each row, once it counts.
let recordWrites = (loop: t, {event: {subject}} as run: run, writes) =>
  switch loop.runtime.hostState->HostState.onRowStored {
  | None => ()
  | Some(onRowStored) =>
    let chainId = subject->chainIdOf
    let block = subject->blockOf
    run->onStored(() =>
      writes->Map.forEachWithKey((row, {table: {entityConfig, scope}, id: entityId, key}: cell) =>
        onRowStored({
          entityConfig,
          scope,
          key,
          change: switch row->Null.toOption {
          | Some(entity) => Set({entityId, entity, chainId, block})
          | None => Delete({entityId, chainId, block})
          },
        })
      )
    )
  }

let keepWritten = (loop: t, run: run) =>
  switch run.writes->Null.toOption {
  | None => ()
  | Some(writes) =>
    run.writes = Null.null
    loop->check(run, writes)
    loop->recordWrites(run, writes)
    writes->Map.forEachWithKey((row, cell) => {
      let {position} = run.event
      loop->putRowOf(cell, row, ~position, ~leftAt=position)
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
    Microtasks.onceOver(() => RunScope.outside(() => turn(loop)))
  }

let stopWatching = (loop: t) =>
  switch loop.stuckTimer->Null.toOption {
  | Some(timer) =>
    (loop->clock).clearTimeout(timer)
    loop.stuckTimer = Null.null
  | None => ()
  }

let endBatch = (loop: t, exn) => {
  loop->stopWatching
  switch loop.batch {
  | None => ()
  | Some({reject}) =>
    loop.batch = None
    reject(exn)
  }
}

let failBatch = (loop: t, exn) => {
  if loop.batch !== None {
    // The lines of the event at the front may tell what led to it.
    switch loop.events->Array.get(0) {
    | Some({run}) => run->Null.toOption->Option.forEach(printHeldLines)
    | None => ()
    }
  }
  loop->endBatch(exn)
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
    loop->check(run, writes)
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
