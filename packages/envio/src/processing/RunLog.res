// What Rust hears of the runs: a log of what they did, and the rows they left. It is handed over
// when the event loop turns, and Rust plays it back (`cli/src/engine/run_planner/hand_over.rs`).

open HandlerRun
open RunState
open RowsAtHand

// As `LogEntry` in Rust, where a test compares them.
type logEntry =
  | @as(0) Starts
  | @as(1) StartsInItsTurn
  | @as(2) GoesOnWith
  | @as(3) Reads
  | @as(4) AsksFor
  | @as(5) Finds
  | @as(6) Filters
  | @as(7) Matches
  | @as(8) Writes
  | @as(9) IsOver
  | @as(10) IsAborted
  | @as(11) Fails
  | @as(12) ReadsTooMuch
  | @as(13) AwaitsOwnWork
  | @as(14) ForgetsRows
  | @as(15) LetsGoOf
  | @as(16) RanInOrderFrom
  | @as(17) LeftBy
  | @as(18) RanInOrderUntil
  | @as(19) ReadsOutput
  | @as(20) AsksForOutput
  | @as(21) Calls
  | @as(22) LooksUpFor
  | @as(23) LooksUpAtItsTurn
  | @as(24) LeavesThoseBefore
  | @as(25) WaitsForAnswer

// From here on a number in the log is a place in the list of names the hand-over brings.
let firstNamed = 2147483648.

@set_index external setAt: (Uint32Array.t, int, float) => unit = ""

let pushEntry = (loop: t, entry: logEntry, of_: float) => {
  let at = loop.logLength
  if at + 2 > loop.log->TypedArray.length {
    let longer = Uint32Array.fromLength(loop.log->TypedArray.length * 2)
    longer->TypedArray.setArray(loop.log->(Utils.magic: Uint32Array.t => array<int>))
    loop.log = longer
  }
  loop.log->setAt(at, (entry :> int)->Int.toFloat)
  loop.log->setAt(at + 1, of_)
  loop.logLength = at + 2
}

let startEntriesOf = (loop: t, entry, position) => {
  loop.logIsAbout = position
  loop.lastHandOverWithRuns = loop.handOvers
  loop->pushEntry(entry, position -. loop.logCountsFrom)
}

// Has the log be about the run, after it may have been about another one.
let goOnWithEntriesOf = (loop: t, {event: {position}}: run) =>
  if loop.logIsAbout !== position {
    loop->startEntriesOf(GoesOnWith, position)
  }

// Names the cell by its number, or by its place in the list of names if it has none yet.
let pushCell = (loop: t, entry, cell: cell) =>
  switch cell.number {
  | Some(number) => loop->pushEntry(entry, number->Int.toFloat)
  | None =>
    if cell.namedIn !== loop.handOvers {
      cell.namedIn = loop.handOvers
      cell.namedAt = loop.named.namedCells->Array.length
      loop.named.namedCells->Array.push(cell)->ignore
    }
    loop->pushEntry(entry, firstNamed +. cell.namedAt->Int.toFloat)
  }

let pushCall = (loop: t, entry, {callNumber}: call) =>
  loop->pushEntry(entry, callNumber->Int.toFloat)

// The run read the row, or read by the filter and got the rows it matches.
let pushRead = (loop: t, cell: cell, ~matching: option<array<cell>>=?) =>
  switch cell.filter->Null.toOption {
  | None => loop->pushCell(Reads, cell)
  | Some(filter) =>
    loop->pushCell(Filters, cell)
    matching
    ->Option.getOr(filter.matching->Set.toArray)
    ->Array.forEach(cell => loop->pushCell(Matches, cell))
  }

// Throws where the id can't be one of the entity.
let idText = ({id, table: {entityConfig}}: cell) =>
  id->LoadFilter.idTextOrThrow(~table=entityConfig.table)

let nameOf = ({filter, key} as cell: cell) => filter === Null.null ? cell->idText->escapeNul : key

let writtenOf = (loop: t, entityConfig: Internal.entityConfig) =>
  loop.written->Utils.Map.getOrAdd(entityConfig, () => {
    writtenEntity: entityConfig,
    writers: loop.entityWriters(entityConfig.index),
    writtenCells: [],
    left: [],
  })

let pushWritten = (loop: t, cell: cell, row) => {
  loop->pushCell(Writes, cell)
  loop->noteRowPutAtHand(cell)
  let {writtenCells, left} = loop->writtenOf(cell.table.entityConfig)
  writtenCells->Array.push(cell)->ignore
  left->Array.push(row)->ignore
}

// Handlers set a value that no store takes.
exception RefusedRows(exn)

let stageWritten = (
  loop: t,
  {writtenEntity: entityConfig, writers, writtenCells, left}: writtenRows,
) => {
  let client = loop.runtime.hostState->HostState.runtime
  let handle =
    client
    ->StorageClient.arena((~rows) =>
      client->StorageClient.beginChanges(~entity=entityConfig.index, ~rows)
    )
    ->Storage.stageOrThrow(
      ~columns=writers->StagedRows.columnsOf->Array.concat(Storage.changeColumns),
      ~rows=left->Array.length,
      stage =>
        left->Array.forEachWithIndex((entity, row) =>
          try stage->Storage.stageRow(
            ~writers,
            ~row,
            ~entityId=(writtenCells->Array.getUnsafe(row)).id->(Utils.magic: EntityId.t => unknown),
            entity,
          ) catch {
          | error => throw(RefusedRows(entityConfig->Storage.changesErrorOf(error)))
          }
        ),
    )
  ({entity: entityConfig.index, handle}: Runtime.writtenRows)
}

let clearLog = (loop: t) => {
  loop.logLength = 0
  loop.logCountsFrom = loop.front
  loop.logIsAbout = -1.
}

let discard = (loop: t, staged: array<Runtime.writtenRows>) =>
  loop.runtime.hostState
  ->HostState.runtime
  ->StorageClient.discardStaged(staged->Array.map(({handle}) => handle))

let stageAll = (loop: t) => {
  let staged = []
  try {
    loop.written->Map.forEach(written =>
      if written.left->Array.length > 0 {
        staged->Array.push(loop->stageWritten(written))->ignore
      }
    )
    staged
  } catch {
  | exn =>
    loop->discard(staged)
    throw(exn)
  }
}

let noteOutOfOrder = (loop: t) => loop.lastHandOverOutOfOrder = loop.handOvers

// Tells of the events of the stretch before the one at `end`. The stretch goes on from there.
let tellOfStretch = (loop: t, ~end) =>
  switch loop.stretch->Null.toOption {
  | Some({from, changed, used} as stretch) if end > from =>
    loop->pushEntry(RanInOrderFrom, from -. loop.logCountsFrom)
    let leftBy = ref(from)
    changed->Array.forEach(cell => {
      if cell.leftAt !== leftBy.contents {
        leftBy := cell.leftAt
        loop->pushEntry(LeftBy, cell.leftAt -. loop.logCountsFrom)
      }
      loop->pushWritten(cell, cell.row)
    })
    if used->Map.size > 0 {
      used->Map.forEachWithKey((position, call) => {
        loop->pushEntry(LeftBy, position -. loop.logCountsFrom)
        loop->pushCall(ReadsOutput, call)
      })
      used->Map.clear
    }
    loop->pushEntry(RanInOrderUntil, end -. 1. -. loop.logCountsFrom)
    loop.logIsAbout = -1.
    stretch.from = end
    stretch.changed = []
  | _ => ()
  }

let endStretch = (loop: t, ~end) => {
  loop->tellOfStretch(~end)
  loop.stretch = Null.null
  loop->noteOutOfOrder
}

// The run ends the stretch, because it won't count, or because Rust has to tell whether it does.
let leaveOrder = (loop: t, run: run) =>
  if run->isInOrder {
    // One that awaited what it asked for found it as the events before left it.
    let isRight = run.kind === OnceInOrder
    run.kind = Early
    let {position} = run.event
    loop->endStretch(~end=position)
    loop->startEntriesOf(StartsInItsTurn, position)
    if !isRight {
      loop.reads->Array.forEach(cell => loop->pushRead(cell))
      run.outputsUsed
      ->Null.toOption
      ->Option.forEach(calls => calls->Array.forEach(call => loop->pushCall(ReadsOutput, call)))
    }
  }

// Tells that the run that counts of a handler that reads `context.isPreload` failed, once every
// event before its own is over.
let tellOfFailure = (loop: t) =>
  switch loop->eventAt(loop->ranUntil)->Option.flatMap(({run}) => run->Null.toOption) {
  | Some({status: Failed(_), kind: OnceInOrder} as run) =>
    loop->leaveOrder(run)
    loop->pushEntry(Fails, 0.)
    loop.logIsAbout = -1.
  | _ => ()
  }

// Has the log be about what the run asks for, before an entry that names it.
let tellWhoAsks = (loop: t, {event: {position}} as run: run) =>
  if run.kind === Preload || run.kind === OnceInOrder {
    if run.kind === OnceInOrder {
      // The answer is to be as those before left it.
      loop->tellOfStretch(~end=loop->ranUntil)
    }
    run.lastHandOverThatLooksUp = loop.handOvers
    loop->startEntriesOf(run.kind === Preload ? LooksUpFor : LooksUpAtItsTurn, position)
    loop.logIsAbout = -1.
  } else {
    loop->leaveOrder(run)
    loop->goOnWithEntriesOf(run)
  }

// Forgets all runs and rows, so that every event runs again.
let forgetRuns = (loop: t) => {
  loop.events->Array.forEach(({run} as event) => {
    event.hadPreload = false
    switch run->Null.toOption {
    // Rust may have stored the event already, and tell so later.
    | Some({status: Over}) | None => ()
    | Some(run) => run->drop
    }
  })
  loop.epoch = loop.epoch + 1
  loop.messages = []
  loop->clearLog
  loop.named = {namedCells: [], keptFrom: 0}
  loop.unnumbered = []
  loop.awaiting = []
  loop.written->Map.clear
  loop.leftSince = []
  loop.current = Null.null
  loop.stretch = Null.null
  loop->noteOutOfOrder
  loop.nextEventInOrder = loop.front
  loop.firstNeverStarted = loop.front
  loop.nextEventToPreload = loop.front
  loop.lastHandOverThatForgotRows = -1
  loop.lastHandOverThatHoldsBackNewEvents = -1
  loop.frontFromWhichMemoryIsRight = 0.
  loop.mayStartUntil = loop.front -. 1.
  loop->forgetRows
}

// Forgets the calls of effects after a rollback, because other blocks may have other outputs. Calls
// that stored events made and didn't wait for go on, and so do the calls those await. Rust does
// the same.
let forgetCalls = (loop: t) => {
  let kept = Map.make()
  let rec keep = ({callNumber, hasOutput, attempt} as call: call) =>
    if !hasOutput && !(kept->Map.has(callNumber)) {
      kept->Map.set(callNumber, call)
      attempt->Null.toOption->Option.forEach(({uses}) => uses->Array.forEach(keep))
    }
  loop.callsByNumber->Map.forEach(call =>
    if call.isLeftByStored {
      call->keep
    }
  )
  loop.callsByNumber->Map.forEach(({callNumber, attempt}) =>
    if !(kept->Map.has(callNumber)) {
      attempt->Null.toOption->Option.forEach(attempt => attempt.isOver = true)
    }
  )
  loop.callsByNumber = kept
  loop.callsOf->Map.forEach(calls => calls.byKey = Map.make())
}

// The place and the kind of each filter among the names, and the values of its conditions.
let filtersNamed = (cells: array<cell>) => {
  let filters = []
  let values = []
  cells->Array.forEachWithIndex(({filter}, place) =>
    switch filter->Null.toOption {
    | Some({kind, conditions}) =>
      filters->Array.push(place)->ignore
      filters->Array.push(kind)->ignore
      values->Array.push(conditions->Array.map(({values}) => values))->ignore
    | None => ()
    }
  )
  (filters, values)
}

let rec handOver = (
  loop: t,
  ~startsOverAt=?,
  ~isRolledBack=false,
  ~addedEvents: array<Runtime.addedEvents>=[],
  ~batchEnd=?,
) => {
  if loop.lastHandOverThatHoldsBackNewEvents === loop.handOvers {
    loop->pushEntry(WaitsForAnswer, 0.)
  }
  let hasNews =
    loop.logLength > 0 ||
    loop.callsOver->Utils.Array.notEmpty ||
    loop.awaitedOutputs->Utils.Array.notEmpty ||
    loop.outputsLetGoOf->Utils.Array.notEmpty ||
    startsOverAt !== None ||
    addedEvents->Utils.Array.notEmpty ||
    batchEnd !== None
  if hasNews && !(loop.runtime.hostState->HostState.isStopped) {
    switch loop->stageAll {
    | exception RefusedRows(_) =>
      loop.checksRowsBefore = loop.firstNeverStarted
      let added =
        addedEvents->Array.reduce(0, (sum, {blockNumbers}) => sum + blockNumbers->TypedArray.length)
      let known = loop.events->Array.length - added
      let startsOverAt = startsOverAt->Option.getOr(loop.front +. known->Int.toFloat)
      loop->forgetRuns
      loop->handOver(~startsOverAt, ~isRolledBack, ~addedEvents, ~batchEnd?)
    | written =>
      let {named, addedTables} = loop
      let (namedFilters, filterValues) = named.namedCells->filtersNamed
      loop.runtime.hostState
      ->HostState.runtime
      ->Runtime.handOver({
        epoch: loop.epoch,
        ?startsOverAt,
        isRolledBack,
        addedEvents,
        ?batchEnd,
        addedTables,
        namedTables: Uint32Array.fromArray(
          named.namedCells->Array.map(({table: {tableNumber}}) => tableNumber),
        ),
        namedIds: named.namedCells->Array.map(nameOf)->Array.join("\x00"),
        namedFilters: Uint32Array.fromArray(namedFilters),
        filterValues: namedFilters->Utils.Array.isEmpty
          ? ""
          : filterValues->JSON.stringifyAny->Option.getUnsafe,
        addedKinds: loop.addedKinds,
        firstPosition: loop.logCountsFrom,
        log: loop.log->TypedArray.subarray(~start=0, ~end=loop.logLength),
        written,
        addedEffects: loop.addedEffects,
        firstAddedCall: loop.nextCall - loop.addedCalls->Array.length,
        addedCalls: Uint32Array.fromArray(loop.addedCalls),
        awaitedOutputs: Uint32Array.fromArray(loop.awaitedOutputs),
        callsOver: Uint32Array.fromArray(loop.callsOver),
        outputsLetGoOf: Uint32Array.fromArray(loop.outputsLetGoOf),
      })
      loop.addedEffects = []
      loop.addedCalls = []
      loop.awaitedOutputs = []
      loop.callsOver = []
      loop.outputsLetGoOf = []
      loop.unnumbered->Array.push(named)->ignore
      loop.handOvers = loop.handOvers + 1
      loop.named = {namedCells: [], keptFrom: 0}
      loop.addedTables = []
      loop.addedKinds = []
      loop->clearLog
      loop.written->Map.forEach(written => {
        written.writtenCells = []
        written.left = []
      })
    }
  }
}
