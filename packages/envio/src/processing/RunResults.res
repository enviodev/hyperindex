// What happens with what a run did, when it ends or waits.

open HandlerRun
open RunState
open RowsAtHand
open RunLog

// Throws if a row the run wrote has an id that can't be stored, or a value that can't. Values are
// only checked for some events: see `checksRowsBefore`.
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

// For the test indexer, which reports the rows that events left: notes those of the run, to be told
// if it counts.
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

// Records how long the run took, for metrics.
let recordSeconds = (loop: t, {event: {handler: {stat}}, isAtTurn, kind, startedAt}: run) =>
  stat->Option.forEach(stat => {
    let to = loop->clock->Clock.readTimeRef
    isAtTurn && kind !== Preload
      ? stat->HostState.recordHandlerDuration(~duration=Clock.secondsBetween(~from=startedAt, ~to))
      : stat->HostState.recordPreload(~from=startedAt, ~to)
  })

let awaitingRuns = (loop: t) => {
  loop.awaiting = loop.awaiting->Array.filter(({status}) => status === Running)
  loop.awaiting
}

// Later preload runs go by what this one wrote so far.
let noteRowsPreloadLeaves = (loop: t, {writes, event: {position}}: run) =>
  writes
  ->Null.toOption
  ->Option.forEach(writes =>
    writes->Map.forEachWithKey((row, cell) =>
      switch loop.rowsPreloadsLeft->Map.get(cell) {
      | Some((_, leftAt)) if leftAt > position => ()
      | _ => loop.rowsPreloadsLeft->Map.set(cell, (row, position))
      }
    )
  )

// What an earlier preload run left of the row, for another preload run. None once the event that did
// was handled, because then the row at hand is right.
let rowPreloadLeft = (loop: t, {kind, event: {position}}: run, cell) =>
  switch loop.rowsPreloadsLeft->Map.get(cell) {
  | Some((row, leftAt))
    if kind === Preload && leftAt < position && leftAt >= loop.nextEventInOrder =>
    Some(row)
  | _ => None
  }

// The run did all it can without an answer. It is aborted if it asked for something that isn't at
// hand.
let endBurst = (loop: t, run: run) => {
  run.isEndOfBurstWatched = false
  switch run.status {
  | Running if run.kind === Preload || run.kind === OnceInOrder =>
    if run.kind === Preload {
      loop->noteRowsPreloadLeaves(run)
    }
    if run.hasReadTooMuch {
      run.status = Aborted
      loop->recordSeconds(run)
    } else {
      run.awaitsOwnWork = true
    }
  | Running if run.hasMissed || run.hasReadTooMuch =>
    loop->goOnWithEntriesOf(run)

    // It is likely to write the same when it runs again, so the runs after it go by that.
    if run.hasMissed {
      try loop->keepWritten(run) catch {
      // Only a row of a run that counts has to be fit to be stored.
      | _ => ()
      }
    }
    loop->pushEntry(run.hasMissed ? IsAborted : ReadsTooMuch, 0.)
    loop->noteOutOfOrder
    run.status = Aborted
    run.writes = Null.null
    loop->recordSeconds(run)
  | Running if !run.awaitsOwnWork =>
    run.awaitsOwnWork = true
    loop->leaveOrder(run)
    loop->goOnWithEntriesOf(run)
    loop->noteOutOfOrder
    loop->pushEntry(AwaitsOwnWork, 0.)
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

// Takes what a run in order left into the stretch.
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
  switch event.subject {
  // Those for other chains may still go on.
  | Rollback(_) => ()
  | Item(_) =>
    if event.isLastOfChunk || (loop.keepsBlocks && loop->isLastOfBlock(event)) {
      loop->tellOfStretch(~end=position +. 1.)
    }
  }
}
