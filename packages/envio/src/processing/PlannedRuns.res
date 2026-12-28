// Runs the handlers of the events Rust names, one after another, on the rows at hand, and
// hands over what they did: what each read, wrote and asked for, as one log per turn of the
// event loop. Rust plays it back, tells which runs count, and names the next.
//
// Most events run in order, on rows Rust told are right. Of a stretch of those it hears from
// which to which it goes, and once of each row what the last of them left.
//
// A run that asks for a row that isn't at hand is aborted, once it asked for all it can.
// Nothing of it is left but its log lines. So here are only the items, the rows at hand, and
// of the events not stored what their handler printed or failed with.

open PlannedRun

// In the order of `LogEntry` in Rust.
type logEntry =
  | @as(0) Starts
  | @as(1) StartsInItsTurn
  | @as(2) GoesOnWith
  | @as(3) Reads
  | @as(4) AsksFor
  | @as(5) Finds
  | @as(6) Writes
  | @as(7) Spoils
  | @as(8) IsOver
  | @as(9) IsAborted
  | @as(10) Fails
  | @as(11) ReadsTooMuch
  | @as(12) GoesOnByItself
  | @as(13) ForgetsRows
  | @as(14) LetsGoOf
  | @as(15) RanInOrderFrom
  | @as(16) LeftBy
  | @as(17) RanInOrderUntil

// Numbers of rows from here on are places among those the hand-over names.
let firstNamed = 2147483648.

// The rows of one entity that the runs since the last hand-over left, as they are staged.
type rec writtenRows = {
  entityConfig: Internal.entityConfig,
  writers: array<StagedRows.writer>,
  mutable cells: array<cell>,
  mutable rows: array<row>,
  // Which run left each, where it isn't of a stretch.
  mutable by: array<Null.t<runLogged>>,
}

// Where the log tells what a run wrote, and how it ended.
and runLogged = {writer: run, firstWrite: int, endsAt: int}

type chunk = {
  // Those that come later have higher ones, whatever their chain.
  number: int,
  chainId: ChainId.t,
  items: array<Internal.item>,
}

type batch = {
  // The position after its last event.
  end: float,
  resolve: unit => unit,
  reject: exn => unit,
}

// Runs to do, or what comes with them.
type told = {message: Runtime.runHandlers, mutable at: int}

// The rows a hand-over names. The numbers of those before `keptFrom` are of no use: rows were
// let go of since.
type named = {cells: array<cell>, mutable keptFrom: int}

// Events run in order that Rust hasn't heard of, from the one at `from` on, and the rows they
// left.
type stretch = {mutable from: float, mutable changed: array<cell>}

type abort = {promise: promise<unknown>, reject: exn => unit}

type t = {
  runtime: HandlerRuntime.t,
  // Set by `PlannedContext`, which finds the rows of the loop.
  mutable context: Internal.handlerContext,
  entityWriters: int => array<StagedRows.writer>,
  // Counts how often it started over: what Rust answered before is of no use after.
  mutable epoch: int,
  // Those not stored, from the one at `front` on: of the running batch, then of `chunks`.
  mutable events: array<event>,
  mutable front: float,
  mutable chunks: array<chunk>,
  mutable batch: option<batch>,
  tables: array<table>,
  tableOf: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  mutable cellsByNumber: Map.t<int, cell>,
  mutable told: array<told>,
  // The first event that never ran, and up to where those may run.
  mutable nextFresh: float,
  // Unless in order.
  mutable mayStartUntil: float,
  mutable stretch: Null.t<stretch>,
  // What the run in order that goes on read, in case it won't count.
  reads: array<cell>,
  // The last hand-over that tells of anything but events run to their end one after another.
  mutable irregularIn: int,
  // Some store keeps what every block left.
  mutable keepsBlocks: bool,
  // Not once a stretch left a row no store takes: only the run that did is to fail.
  mutable runsInOrder: bool,
  // --- To hand over. ---
  mutable log: Uint32Array.t,
  mutable logLength: int,
  // What positions in it count from, and the event it told of last.
  mutable logFrom: float,
  mutable logOf: float,
  mutable handOvers: int,
  mutable named: named,
  written: Map.t<Internal.entityConfig, writtenRows>,
  mutable addedTables: array<Runtime.rowTable>,
  // What Rust is yet to number, by hand-over.
  mutable unnumbered: array<named>,
  // --- The run that goes on now, until no microtask is left that could be its. ---
  mutable current: Null.t<run>,
  mutable isTickAsked: bool,
  // Nothing to do until something comes.
  mutable isIdle: bool,
  mutable turnedAt: Clock.timeRef,
  // How long the running batch had nothing to do but wait.
  mutable idleSince: Clock.timeRef,
  mutable secondsWaited: float,
  mutable stuckTimer: Null.t<Clock.timer>,
  // The one that awaits answers.
  mutable awaiting: Null.t<run>,
  // What everything asked for in vain in this turn of the event loop gets.
  mutable abort: Null.t<abort>,
}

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

let clock = (loop: t) => loop.runtime.params.hostState->HostState.clock

// --- The log. ---

@set_index external setAt: (Uint32Array.t, int, float) => unit = ""
@set external setLength: (array<'a>, int) => unit = "length"

let push = (loop: t, entry: logEntry, of_: float) => {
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

let tellOf = (loop: t, entry, position) => {
  loop.logOf = position
  loop->push(entry, position -. loop.logFrom)
}

// Another run may have told something since.
let goOnTellingOf = (loop: t, {event: {position}}: run) =>
  if loop.logOf !== position {
    loop->tellOf(GoesOnWith, position)
  }

let cellOf = (table: table, id: EntityId.t) => {
  let key = table.entityConfig.table.entityIdToKey(id)
  switch table.cells->Map.get(key) {
  | Some(cell) => cell
  | None =>
    let cell = {
      table,
      key,
      id,
      number: None,
      namedIn: -1,
      namedAt: 0,
      isAtHand: false,
      row: Null.null,
      leftAt: 0.,
    }
    table.cells->Map.set(key, cell)
    cell
  }
}

// The cell by its number, or by its place among those this hand-over names.
let pushCell = (loop: t, entry, cell: cell) =>
  switch cell.number {
  | Some(number) => loop->push(entry, number->Int.toFloat)
  | None =>
    if cell.namedIn !== loop.handOvers {
      cell.namedIn = loop.handOvers
      cell.namedAt = loop.named.cells->Array.length
      loop.named.cells->Array.push(cell)->ignore
    }
    loop->push(entry, firstNamed +. cell.namedAt->Int.toFloat)
  }

// Throws where the id can't be one of the entity.
let idText = ({id, table: {entityConfig}}: cell) =>
  id->LoadFilter.idTextOrThrow(~table=entityConfig.table)

// Lets go of every row at hand and its number. Runs that go on by themselves still know those
// they wrote, were told of or wait for.
let forgetRows = (loop: t) => {
  let release = (named: named) => named.keptFrom = named.cells->Array.length
  loop.unnumbered->Array.forEach(release)
  release(loop.named)
  loop.cellsByNumber = Map.make()
  loop.tables->Array.forEach(table => table.cells = Map.make())
  let keep = (cell: cell) => {
    cell.table.cells->Map.set(cell.key, cell)
    cell.number = None
    cell.namedIn = -1
    cell.isAtHand = false
  }
  loop.events->Array.forEach(({run}) =>
    switch run->Null.toOption {
    | Some({status: Running, writes, ownRows, asked}) =>
      [writes, ownRows]->Array.forEach(rows =>
        rows
        ->Null.toOption
        ->Option.forEach(rows => rows->Map.forEachWithKey((_, cell) => keep(cell)))
      )
      asked->Array.forEach(({askedFor}) => keep(askedFor))
    | _ => ()
    }
  )
}

let tableFor = (loop: t, ~entityConfig: Internal.entityConfig, ~scope) =>
  loop.tableOf
  ->Utils.Map.getOrAdd(entityConfig, Map.make)
  ->Utils.Map.getOrAdd(scope, () => {
    let table = {
      tableNumber: loop.tables->Array.length,
      entityConfig,
      scope,
      toEntity: entityConfig.table->EntityBuilder.of_,
      cells: Map.make(),
      // Worth asking for until it shows otherwise.
      foundShare: 0.5,
      readsNotAtHand: 0,
    }
    loop.tables->Array.push(table)->ignore
    loop.addedTables
    ->Array.push({
      Runtime.entity: entityConfig.index,
      chainId: ?(scope->Internal.chainScopeChainId),
      conditions: LoadFilter.make(
        ~filter=EntityFilter.byIds([])->EntityFilter.scoped(~table=entityConfig.table, ~scope),
        ~table=entityConfig.table,
        ~column=field => field.pgDbFieldName,
      ),
    })
    ->ignore
    table
  })

// --- What the runs hand over. ---

let writtenOf = (loop: t, entityConfig: Internal.entityConfig) =>
  loop.written->Utils.Map.getOrAdd(entityConfig, () => {
    entityConfig,
    writers: loop.entityWriters(entityConfig.index),
    cells: [],
    rows: [],
    by: [],
  })

// No store takes a value the handlers set.
exception RefusedRows(exn)
exception RefusedRow({by: Null.t<runLogged>, error: exn})

let stageWritten = (loop: t, {entityConfig, writers, cells, rows, by}: writtenRows) => {
  let client = loop.runtime.params.hostState->HostState.runtime
  let handle =
    client
    ->StorageClient.arena((~rows) =>
      client->StorageClient.beginChanges(~entity=entityConfig.index, ~rows)
    )
    ->Storage.stageOrThrow(
      ~columns=writers->StagedRows.columnsOf->Array.concat(Storage.changeColumns),
      ~rows=rows->Array.length,
      stage =>
        rows->Array.forEachWithIndex((entity, row) =>
          try stage->Storage.stageRow(
            ~writers,
            ~row,
            ~entityId=(cells->Array.getUnsafe(row)).id->(Utils.magic: EntityId.t => unknown),
            entity,
          ) catch {
          | error =>
            throw(
              RefusedRow({
                by: by->Array.getUnsafe(row),
                error: RefusedRows(entityConfig->Storage.changesErrorOf(error)),
              }),
            )
          }
        ),
    )
  ({entity: entityConfig.index, handle}: Runtime.writtenRows)
}

let clearLog = (loop: t) => {
  loop.logLength = 0
  loop.logFrom = loop.front
  loop.logOf = -1.
}

// The run fails on what it wrote. Others may have read it since.
let refuse = (loop: t, {writer, firstWrite, endsAt} as by: runLogged, error) => {
  writer.status = Failed(error)
  let at = ref(firstWrite)
  while at.contents < endsAt {
    loop.log->setAt(at.contents, (Spoils :> int)->Int.toFloat)
    at := at.contents + 2
  }
  loop.log->setAt(endsAt, (Fails :> int)->Int.toFloat)
  loop.written->Map.forEach(written => {
    let isKept = written.by->Array.map(other => other->Null.toOption !== Some(by))
    let keep = array => array->Array.filterWithIndex((_, at) => isKept->Array.getUnsafe(at))
    written.cells = keep(written.cells)
    written.rows = keep(written.rows)
    written.by = keep(written.by)
  })
}

exception RefusedStretch

let rec stageAll = (loop: t) => {
  let staged = []
  switch loop.written->Map.forEach(written =>
    if written.rows->Array.length > 0 {
      staged->Array.push(loop->stageWritten(written))->ignore
    }
  ) {
  | () => staged
  | exception RefusedRow({by, error}) =>
    loop.runtime.params.hostState
    ->HostState.runtime
    ->StorageClient.discardStaged(staged->Array.map(({handle}) => handle))
    switch by->Null.toOption {
    | Some(by) =>
      loop->refuse(by, error)
      loop->stageAll
    | None => throw(RefusedStretch)
    }
  }
}

let isIrregular = (loop: t) => loop.irregularIn = loop.handOvers

// Tells of the events of the stretch before the one at `end`, and has it go on from there.
let tellOfStretch = (loop: t, ~end) =>
  switch loop.stretch->Null.toOption {
  | Some({from, changed} as stretch) if end > from =>
    loop->push(RanInOrderFrom, from -. loop.logFrom)
    let leftBy = ref(from)
    changed->Array.forEach(cell => {
      if cell.leftAt !== leftBy.contents {
        leftBy := cell.leftAt
        loop->push(LeftBy, cell.leftAt -. loop.logFrom)
      }
      loop->pushCell(Writes, cell)
      let {cells, rows, by} = loop->writtenOf(cell.table.entityConfig)
      cells->Array.push(cell)->ignore
      rows->Array.push(cell.row)->ignore
      by->Array.push(Null.null)->ignore
    })
    loop->push(RanInOrderUntil, end -. 1. -. loop.logFrom)
    loop.logOf = -1.
    stretch.from = end
    stretch.changed = []
  | _ => ()
  }

let endStretch = (loop: t, ~end) => {
  loop->tellOfStretch(~end)
  loop.stretch = Null.null
  loop->isIrregular
}

// The run doesn't count, or not for sure.
let leaveOrder = (loop: t, run: run) =>
  if run.isInOrder {
    run.isInOrder = false
    let {position} = run.event
    loop->endStretch(~end=position)
    loop->tellOf(StartsInItsTurn, position)
    loop.reads->Array.forEach(cell => loop->pushCell(Reads, cell))
  }

// Lets go of every run and row. All events run anew.
let forgetRuns = (loop: t) => {
  loop.events->Array.forEach(({run}) =>
    switch run->Null.toOption {
    // It may count: Rust tells later than it stores.
    | Some({status: Over}) | None => ()
    | Some(run) => run->drop
    }
  )
  loop.epoch = loop.epoch + 1
  loop.told = []
  loop->clearLog
  loop.named = {cells: [], keptFrom: 0}
  loop.unnumbered = []
  loop.awaiting = Null.null
  loop.written->Map.clear
  loop.current = Null.null
  loop.stretch = Null.null
  loop->isIrregular
  loop.nextFresh = loop.front
  loop.mayStartUntil = loop.front -. 1.
  loop->forgetRows
}

let rec handOver = (
  loop: t,
  ~startsOverAt=?,
  ~isRolledBack=false,
  ~addedEvents: array<Runtime.addedEvents>=[],
  ~batchEnd=?,
) => {
  let hasNews =
    loop.logLength > 0 ||
    startsOverAt !== None ||
    addedEvents->Utils.Array.notEmpty ||
    batchEnd !== None
  if hasNews && !(loop.runtime.params.hostState->HostState.isStopped) {
    switch loop->stageAll {
    | exception RefusedStretch =>
      loop.runsInOrder = false
      let added =
        addedEvents->Array.reduce(0, (sum, {blockNumbers}) => sum + blockNumbers->TypedArray.length)
      let known = loop.events->Array.length - added
      let startsOverAt = startsOverAt->Option.getOr(loop.front +. known->Int.toFloat)
      loop->forgetRuns
      loop->handOver(~startsOverAt, ~isRolledBack, ~addedEvents, ~batchEnd?)
    | written =>
      let {named, addedTables} = loop
      loop.runtime.params.hostState
      ->HostState.runtime
      ->Runtime.handOver({
        epoch: loop.epoch,
        ?startsOverAt,
        isRolledBack,
        addedEvents,
        ?batchEnd,
        addedTables,
        namedTables: Uint32Array.fromArray(
          named.cells->Array.map(({table: {tableNumber}}) => tableNumber),
        ),
        namedIds: named.cells->Array.map(idText)->Array.join("\x00"),
        firstPosition: loop.logFrom,
        log: loop.log->TypedArray.subarray(~start=0, ~end=loop.logLength),
        written,
      })
      loop.unnumbered->Array.push(named)->ignore
      loop.handOvers = loop.handOvers + 1
      loop.named = {cells: [], keptFrom: 0}
      loop.addedTables = []
      loop->clearLog
      loop.written->Map.forEach(written => {
        written.cells = []
        written.rows = []
        written.by = []
      })
    }
  }
}

// --- What handlers do. ---

let makeAbort = (loop: t) =>
  switch loop.abort->Null.toOption {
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

let read = (loop: t, run: run, cell) => {
  run.readsCount = run.readsCount + 1
  if run.isInOrder {
    loop.reads->Array.push(cell)->ignore
  } else {
    loop->goOnTellingOf(run)
    loop->pushCell(Reads, cell)
  }
}

// Answers what the run asked for first, once all it waits for is there. What its branches ask
// for then belongs to the next round.
let rec answerRound = (loop: t, run: run) =>
  switch run.asked->Array.get(0) {
  | Some({inRound}) if run.asked->Array.every(({answered}) => answered !== None) =>
    let {asked} = run
    run.asked = asked->Array.filter(asked => asked.inRound > inRound)
    run.round = inRound + 1
    asked->Array.forEach(({askedFor, isOwnWrite, answered, answer} as asked) =>
      if asked.inRound === inRound {
        if !isOwnWrite {
          loop->read(run, askedFor)
        }
        answer(answered->Option.getUnsafe)
      }
    )
    loop->answerNextRound(run)
  | _ => ()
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

let waitFor = (loop: t, run: run, cell, ~isOwnWrite, ~answered, ~answer) => {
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
  let asked = {askedFor: cell, inRound, isOwnWrite, answered, answer}
  run.asked = switch run.asked->Array.findIndex(other => other.inRound > inRound) {
  | -1 => run.asked->Array.concat([asked])
  | later => run.asked->Array.toSpliced(~start=later, ~remove=0, ~insert=[asked])
  }
  loop->answerNextRound(run)
}

let toPromise = answer =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => Promise.reject(exn->Utils.prettifyExn)
  }

// The run asked for all it can without an answer.
let endBurst = (loop: t, run: run) => {
  run.isBurstWatched = false
  switch run.status {
  | Running if run.hasMissed || run.hasReadTooMuch =>
    loop->goOnTellingOf(run)
    loop->push(run.hasMissed ? IsAborted : ReadsTooMuch, 0.)
    loop->isIrregular
    run.status = Aborted
    run.lines = Null.null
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
    if loop.batch !== None {
      loop.secondsWaited = loop.secondsWaited +. loop->clock->Clock.secondsSince(loop.idleSince)
    }
    RunWaits.onMicrotasksOver(() => RunScope.outside(() => turn(loop)))
  }

// --- The loop. ---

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

// The event at the front has nothing to do but wait, maybe for good.
let watchForStuck = (loop: t) =>
  switch (loop.batch, loop.events->Array.get(0)) {
  | (Some({end}), Some({isStuck: false} as event))
    if event.position < end && loop.stuckTimer === Null.null =>
    loop.stuckTimer =
      (loop->clock).setTimeout(
        ~label=RunLoop.stuckLabel,
        () => {
          loop.stuckTimer = Null.null
          event.isStuck = true
          event.run->Null.toOption->Option.forEach(printHeldLines)
        },
        millisUntilStuck,
      )->Null.make
  | _ => ()
  }

let isLastOfBlock = (loop: t, {item, position}: event) =>
  switch loop.events->Array.get((position -. loop.front)->Float.toInt + 1) {
  | Some({item: next}) =>
    next->Internal.getItemBlockNumber !== item->Internal.getItemBlockNumber ||
      next->Internal.getItemChainId !== item->Internal.getItemChainId
  | None => true
  }

let checkIds = writes =>
  writes->Map.forEachWithKey((_, cell: cell) =>
    if cell.number === None {
      cell->idText->ignore
    }
  )

// Of a run in order.
let addToStretch = (loop: t, {writes, event} as run: run, stretch) => {
  let {position} = event
  switch writes->Null.toOption {
  | None => ()
  | Some(writes) =>
    checkIds(writes)
    run.writes = Null.null
    writes->Map.forEachWithKey((row, cell) => {
      if cell.leftAt < stretch.from {
        stretch.changed->Array.push(cell)->ignore
      }
      cell.isAtHand = true
      cell.row = row
      cell.leftAt = position
    })
  }
  if event.isLastOfChunk {
    loop->tellOfStretch(~end=position +. 1.)
    loop->handOver
  } else if loop.keepsBlocks && loop->isLastOfBlock(event) {
    loop->tellOfStretch(~end=position +. 1.)
  }
}

let keepWritten = (loop: t, run: run) =>
  switch run.writes->Null.toOption {
  | None => loop->push(IsOver, 0.)
  | Some(writes) =>
    run.writes = Null.null
    let firstWrite = loop.logLength
    let logged = {writer: run, firstWrite, endsAt: firstWrite + 2 * writes->Map.size}->Null.make
    checkIds(writes)
    writes->Map.forEachWithKey((row, cell) => {
      loop->pushCell(Writes, cell)
      cell.isAtHand = true
      cell.row = row
      cell.leftAt = run.event.position
      let {cells, rows, by} = loop->writtenOf(cell.table.entityConfig)
      cells->Array.push(cell)->ignore
      rows->Array.push(row)->ignore
      by->Array.push(logged)->ignore
    })
    loop->push(IsOver, 0.)
  }

let invoke = ({runtime, context}: t, item) => runtime->HandlerRuntime.invokeHandler(~context, item)

// Those run early may have to run again, so only so many do.
let mayStartNext = (loop: t) =>
  loop.nextFresh < loop.front +. loop.events->Array.length->Int.toFloat &&
    (loop.stretch !== Null.null || loop.nextFresh <= loop.mayStartUntil)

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
    // Rust can do nothing about part of a stretch.
    if loop.stretch === Null.null {
      loop->handOver
    }
    NodeJs.setImmediate(() => loop->turn)
  } else {
    switch loop.told->Array.get(0) {
    | None if loop->mayStartNext =>
      let position = loop.nextFresh
      loop.nextFresh = position +. 1.
      loop->start(position, ~isFresh=true, ~startedAt=now)
    | None =>
      loop->tellOfStretch(~end=loop.nextFresh)
      loop->handOver
      loop.isIdle = true
      loop.idleSince = now
      loop->watchForStuck
    | Some(told) => loop->goOnWith(told, ~now)
    }
  }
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
  {introducedNumbers, introducedTables, introducedIds}: Runtime.runHandlers,
) =>
  introducedIds->Array.forEachWithIndex((id, at) => {
    let table = loop.tables->Array.getUnsafe(introducedTables->TypedArray.get(at)->Option.getUnsafe)
    let number = introducedNumbers->TypedArray.get(at)->Option.getUnsafe
    let cell = table->cellOf(id->S.parseOrThrow(table.entityConfig.table->Table.getIdSchema))
    cell.number = Some(number)
    loop.cellsByNumber->Map.set(number, cell)
  })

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

and takeAnswers = (loop: t, {positions, rowEnds, rowNumbers} as message: Runtime.runHandlers) => {
  let from = switch positions->TypedArray.length {
  | 0 => 0
  | runs => rowEnds->TypedArray.get(runs - 1)->Option.getUnsafe
  }
  switch loop.awaiting->Null.toOption {
  | Some({status: Running} as run) if from < rowNumbers->TypedArray.length =>
    for at in from to rowNumbers->TypedArray.length - 1 {
      loop->takeRow(message, at, (cell, row) => {
        run.ownRows->Null.toOption->Option.forEach(ownRows => ownRows->Map.set(cell, row))
        run.asked
        ->Array.find(({askedFor, answered}) => askedFor === cell && answered === None)
        ->Option.forEach(asked => asked.answered = Some(row))
      })
    }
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
    hasMissed: false,
    hasReadTooMuch: false,
    readsCount: 0,
    ownRows: hasOwnRows ? Map.make()->Null.make : Null.null,
    awaitsAnswers,
    asked: noneAsked,
    round: 0,
    isRoundOpen: false,
    goesOnByItself: false,
    isBurstWatched: false,
    writes: Null.null,
    lines: Null.null,
    linesMade: 0,
    refusals: 0,
    startedAt,
  }
  event.run = run->Null.make
  if isInOrder {
    loop.reads->setLength(0)
  } else {
    loop->tellOf(Starts, position)
  }
  switch withRows {
  | Some(({rowEnds} as message, at)) =>
    let from = at === 0 ? 0 : rowEnds->TypedArray.get(at - 1)->Option.getUnsafe
    for at in from to rowEnds->TypedArray.get(at)->Option.getUnsafe - 1 {
      loop->takeRow(message, at, (cell, row) => {
        cell.isAtHand = true
        cell.row = row
        cell.leftAt = 0.
        run.ownRows->Null.toOption->Option.forEach(ownRows => ownRows->Map.set(cell, row))
      })
    }
  | None => ()
  }
  if run.awaitsAnswers {
    loop.awaiting = run->Null.make
  }
  loop.current = run->Null.make
  switch RunScope.enter(PlannedHandler(run), invoke, loop, event.item) {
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
      | _ => loop->keepWritten(run)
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
    run.event.stat->Option.forEach(stat =>
      stat->HostState.recordHandlerDuration(
        ~duration=loop->clock->Clock.secondsSince(run.startedAt),
      )
    )
  | Aborted | Over | Failed(_) | Stored | Dropped => ()
  }
  if loop.current->Null.toOption === Some(run) {
    loop.current = Null.null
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
    cell.isAtHand = true
    cell.row = row
    cell.leftAt = 0.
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

// Has the run ask for the row, whose event is run again once it is there.
let miss = (loop: t, run: run, cell) => {
  loop->leaveOrder(run)
  loop->goOnTellingOf(run)
  loop->pushCell(AsksFor, cell)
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

// The row as the run finds it. `answer` makes it what the handler asked for.
let rec ask = (loop: t, run: run, cell: cell, ~answer: (run, row) => result<unknown, exn>): promise<
  unknown,
> => {
  let written = run->writtenIn(cell)
  switch written === None ? loop->find(run, cell) : written {
  | exception exn => toPromise(Error(exn))
  | _ if run.status !== Running => loop->makeAbort
  // What other branches of it wait for comes first.
  | Some(row) if run.asked->Utils.Array.isEmpty =>
    if written === None {
      loop->read(run, cell)
    }
    if run.readsCount > maxReads && run.ownRows === Null.null && !run.isInOrder {
      run.hasReadTooMuch = true
      loop->makeAbort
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
        loop->waitFor(run, cell, ~isOwnWrite=written !== None, ~answered=found, ~answer=row =>
          switch run->answer(row) {
          | Ok(value) => resolve(value)
          | Error(exn) => reject(exn->Utils.prettifyExn)
          }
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
        | _ => loop->makeAbort
        }
      )
    }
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
    nextFresh: 1.,
    mayStartUntil: 0.,
    stretch: Null.null,
    reads: [],
    irregularIn: -1,
    keepsBlocks: runtime.params.config.userEntities->Array.some(({storage}) => storage.clickhouse),
    runsInOrder: true,
    log: Uint32Array.fromLength(4_096),
    logLength: 0,
    logFrom: 1.,
    logOf: 0.,
    handOvers: 0,
    named: {cells: [], keptFrom: 0},
    written: Map.make(),
    addedTables: [],
    unnumbered: [],
    current: Null.null,
    isTickAsked: false,
    isIdle: true,
    turnedAt: now,
    idleSince: now,
    secondsWaited: 0.,
    stuckTimer: Null.null,
    awaiting: Null.null,
    abort: Null.null,
  }
}

// --- What Rust tells. ---

let storeUpTo = (loop: t, front) => {
  let count = (front -. loop.front)->Float.toInt
  if count > 0 {
    loop->stopWatching
    for at in 0 to count - 1 {
      let {run, stat} = loop.events->Array.getUnsafe(at)
      switch run->Null.toOption {
      | Some(run) =>
        run.status = Stored
        run->printHeldLines
      | None => ()
      }
      stat->Option.forEach(HostState.countHandled)
    }
    loop.events->Array.splice(~start=0, ~remove=count, ~insert=[])
    loop.front = front
    loop.nextFresh = Math.max(loop.nextFresh, front)
  }
}

let handlerError = (loop: t, item: Internal.item, exn) => {
  let kind = switch item {
  | Block(_) => "block"
  | Event(_) => "event"
  | Transaction({name}) => `"${name}" transaction`
  }
  RunLoop.HandlerError({
    message: `Unexpected error in the ${kind} handler. Please handle the error to keep the indexer running smoothly.`,
    exn,
    logger: loop.runtime.params.hostState->HostState.loggerForItem(item),
  })
}

// Every run up to a hand-over counts. So do those since, if each was the next event's and
// found its rows, and those to come.
let goOnInOrder = (loop: t, {handOvers, position, wrongRows}: Runtime.settled) =>
  if wrongRows->TypedArray.length === 0 {
    if loop.runsInOrder && loop.irregularIn < handOvers && loop.stretch === Null.null {
      loop.stretch = {from: loop.nextFresh, changed: []}->Null.make
    }
  } else {
    wrongRows->TypedArray.forEach(number =>
      switch loop.cellsByNumber->Map.get(number) {
      | Some({isAtHand: true, leftAt} as cell) if leftAt < position =>
        cell.isAtHand = false
        loop->pushCell(LetsGoOf, cell)
        loop->isIrregular
      | _ => ()
      }
    )
  }

let receive = (
  loop: t,
  {
    epoch,
    answers,
    numbers,
    mayStartUntil,
    ?settled,
    front,
    hasFailed,
    ?refusal,
  } as message: Runtime.runHandlers,
) => {
  if !(loop.runtime.params.hostState->HostState.isStopped) {
    // Whatever it started over since, these events are stored.
    loop->storeUpTo(front)
    switch loop.batch {
    | Some({end, resolve}) if front >= end =>
      loop.batch = None
      resolve()
    | _ => ()
    }
  }
  if epoch === loop.epoch && !(loop.runtime.params.hostState->HostState.isStopped) {
    let at = ref(0)
    for _ in 1 to answers {
      loop.unnumbered
      ->Array.shift
      ->Option.forEach(({cells, keptFrom}) =>
        cells->Array.forEachWithIndex((cell, place) => {
          let number = numbers->TypedArray.get(at.contents)->Option.getUnsafe
          at := at.contents + 1
          if place >= keptFrom {
            cell.number = Some(number)
            loop.cellsByNumber->Map.set(number, cell)
          }
        })
      )
    }
    switch (refusal, loop.events->Array.get(0)) {
    | (Some({message, reason}), _) =>
      loop->failBatch(Persistence.StorageError({message, reason: Utils.Error.make(reason)}))
    | (None, Some({item, run})) if hasFailed =>
      switch run->Null.toOption {
      | Some({status: Failed(RefusedRows(_) as exn)}) => loop->failBatch(exn)
      | Some({status: Failed(exn)}) => loop->failBatch(loop->handlerError(item, exn))
      | _ => ()
      }
    | _ => ()
    }
    loop.told->Array.push({message, at: 0})->ignore
    loop.mayStartUntil = mayStartUntil
    settled->Option.forEach(settled => loop->goOnInOrder(settled))
    loop->wake(~turn)
  }
}

// --- The events. ---

let eventsOf = (loop: t, items) => {
  let first = loop.front +. loop.events->Array.length->Int.toFloat
  let events = []
  let items = items->Array.filter(HandlerRuntime.hasHandler)
  items->Array.forEachWithIndex((item, at) =>
    events
    ->Array.push({
      item,
      stat: switch item {
      | Internal.Event({eventConfig}) =>
        Some(loop.runtime.params.hostState->HostState.handlerStatFor(eventConfig))
      | Block(_) | Transaction(_) => None
      },
      position: first +. at->Int.toFloat,
      isLastOfChunk: at === items->Array.length - 1,
      run: Null.null,
      isStuck: false,
      linesPrinted: 0,
    })
    ->ignore
  )
  events
}

// Puts the items after all others.
let addItems = (loop: t, items: array<Internal.item>): array<Runtime.addedEvents> => {
  let events = loop->eventsOf(items)
  loop.events->Array.pushMany(events)
  // It may start them already.
  loop->wake(~turn)
  let added = []
  let from = ref(0)
  events->Array.forEachWithIndex(({item}, at) => {
    let chainId = item->Internal.getItemChainId
    if (
      at === events->Array.length - 1 ||
        (events->Array.getUnsafe(at + 1)).item->Internal.getItemChainId !== chainId
    ) {
      added
      ->Array.push({
        Runtime.chainId,
        blockNumbers: Uint32Array.fromArray(
          events
          ->Array.slice(~start=from.contents, ~end=at + 1)
          ->Array.map(({item}) => item->Internal.getItemBlockNumber),
        ),
      })
      ->ignore
      from := at + 1
    }
  })
  added
}

// Forgets every run and row, and the events from `end` on. Those of the chunks left follow
// again.
let startOver = (loop: t, ~end) => {
  loop->forgetRuns
  loop.events->setLength((end -. loop.front)->Float.toInt)
}

let batchEnd = (loop: t) =>
  switch loop.batch {
  | Some({end}) => end
  | None => loop.front
  }

let startOverWithChunks = (loop: t, ~isRolledBack=false) => {
  let end = loop->batchEnd
  loop->startOver(~end)
  let addedEvents = loop.chunks->Array.flatMap(({items}) => loop->addItems(items))
  loop->handOver(~startsOverAt=end, ~isRolledBack, ~addedEvents)
}

// The items of a batch of the chain to come, after those of the chunk `follows`
// names: what JavaScript was handed after that one is not to be run any more, nor
// is any of the chain where it names none.
let receiveChunk = (loop: t, ~chainId, ~number, ~follows, items) => {
  let left = loop.chunks->Array.filter(chunk =>
    chunk.chainId !== chainId ||
      switch follows {
      | Some(follows) => chunk.number <= follows
      | None => false
      }
  )
  let isAnyDropped = left->Array.length < loop.chunks->Array.length
  loop.chunks = left
  loop.chunks->Array.push({number, chainId, items})->ignore
  if isAnyDropped {
    loop->startOverWithChunks
  } else {
    let addedEvents = loop->addItems(items)
    loop->handOver(~addedEvents)
  }
}

// Every item handed over may be of blocks a rollback took back.
let rollBack = (loop: t) => {
  loop.chunks = []
  loop->startOverWithChunks(~isRolledBack=true)
}

// The items of the batch that starts, in order. Its events are the next, or all start over.
let takeBatch = (
  loop: t,
  ~chains: array<Runtime.chainItems>,
  ~startsOver,
  ~read: (~chainId: ChainId.t, ChainBuffer.builtItems) => array<Internal.item>,
) => {
  // What ran ahead may have left out what a block left.
  let isBlockLost =
    !loop.keepsBlocks &&
    loop.runtime.params.hostState->HostState.historyChainIds->Utils.Array.notEmpty
  loop.keepsBlocks = loop.keepsBlocks || isBlockLost
  let startsOver = startsOver || (isBlockLost && loop.nextFresh > loop.front)
  let before = loop.chunks
  let taken = chains->Array.map(ofChain =>
    switch ofChain {
    | InChunk({chainId, chunk: number}) =>
      loop.chunks =
        loop.chunks->Array.filter(chunk => chunk.chainId !== chainId || chunk.number >= number)
      switch loop.chunks->Array.find(chunk => chunk.number === number) {
      | Some(chunk) =>
        loop.chunks = loop.chunks->Array.filter(other => other !== chunk)
        chunk
      | None =>
        JsError.throwWithMessage(
          `Internal error: a batch of chain ${chainId->ChainId.toString} names chunk ${number->Int.toString} of its items, which JavaScript doesn't hold.`,
        )
      }
    | Built({chainId, items}) =>
      loop.chunks = loop.chunks->Array.filter(chunk => chunk.chainId !== chainId)
      {number: -1, chainId, items: read(~chainId, items)}
    }
  )
  // The chunks it was handed, then items it wasn't.
  let areNext =
    taken->Array.everyWithIndex((chunk, at) =>
      before->Array.get(at)->Option.getOr(chunk) === chunk
    ) && loop.chunks->Array.length === Math.Int.max(0, before->Array.length - taken->Array.length)
  let items = taken->Array.flatMap(({items}) => items)
  let count = items->Array.filter(HandlerRuntime.hasHandler)->Array.length->Int.toFloat
  let batchEnd = loop.front +. count
  if areNext && !startsOver {
    let unknown = taken->Array.slice(~start=before->Array.length)->Array.flatMap(({items}) => items)
    let addedEvents = loop->addItems(unknown)
    loop->handOver(~addedEvents, ~batchEnd)
  } else {
    let {front} = loop
    loop->startOver(~end=front)
    let addedEvents =
      [items]
      ->Array.concat(loop.chunks->Array.map(({items}) => items))
      ->Array.flatMap(items => loop->addItems(items))
    loop->handOver(~startsOverAt=front, ~addedEvents, ~batchEnd)
  }
  (items, batchEnd)
}

// Resolves once the events of the batch are stored, with the seconds in which there was
// nothing to do but wait.
let whenStored = (loop: t, ~end) =>
  if end <= loop.front {
    Promise.resolve(0.)
  } else {
    loop.secondsWaited = 0.
    loop.idleSince = loop->clock->Clock.readTimeRef
    Promise.make((resolve, reject) => {
      loop.batch = Some({end, resolve: () => resolve(loop.secondsWaited), reject})
      if loop.isIdle {
        loop->watchForStuck
      }
    })
  }
