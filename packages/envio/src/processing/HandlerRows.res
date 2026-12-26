// The rows runs of handlers read and write, each in one cell from the first time some
// run asks for it until there are too many, and the answers to what they filter by.
// Rust keeps rows between batches; storage has the rest.
//
// A run at its event's turn sees the rows as the events before it left them. An early run
// sees what those are about to leave, as far as their runs got: a walk goes over the events
// that started, in order, and each leaves in the cells what it wrote.

open HandlerRun

// What goes on with the runs.
type listener = {
  // All the run waits for is there.
  completed: run => unit,
  // Some of it never will be: storage refused it.
  refused: (run, waitedFor => bool) => unit,
  // An effect the run called failed, which only fails this run.
  effectFailed: run => unit,
  readAtTurnFailed: exn => unit,
  // Something came that there may be more to do with.
  arrived: unit => unit,
  // The run asked for something not at hand, and may ask for more until its burst is over.
  burstStarted: run => unit,
}

type t = {
  hostState: HostState.t,
  tables: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  mutable listener: listener,
  // The furthest position of an event stored.
  mutable lastStored: float,
  // Of the latest walk.
  mutable walkNumber: int,
  // The run the walk waits for to go on.
  mutable runInWalk: Null.t<run>,
  // Some early run is to call an effect once nothing it read may change any more. The next
  // walk notes which rows may.
  mutable hasCallsToMake: bool,
  mutable walkNotesChanges: bool,
  mutable era: int,
  // Counts rollbacks: what was asked before one is of no use after.
  mutable epoch: int,
  // How long it lately took to bring rows early runs wanted.
  mutable bringSeconds: float,
  // Rows read as of an earlier batch than this may be older than what a cell let go of
  // held.
  mutable leastBatch: float,
  // About how much memory was taken since some was let go of last.
  mutable bytes: float,
  maxBytes: float,
  // The tables with rows Rust is to be told early runs want.
  mutable wantedIn: array<table>,
  mutable wantedAnswers: array<filterAnswer>,
  mutable isReadingAnswers: bool,
  mutable cellsAtTurn: array<cell>,
  mutable answersAtTurn: array<filterAnswer>,
  // Runs left behind get what they wait for, since it showed that others may wait for them.
  mutable answersRunsLeftBehind: bool,
  // Events that are over, stored or not to be handled, with a run left behind that still
  // waits for something. The loop has it answered next.
  mutable unansweredEvents: array<event>,
  // The calls of effects runs left behind are not to make without need, the latest last.
  mutable withheldCalls: array<outputCall>,
}

// Of a cell or an answer, beside its rows.
let bytesPerCell = 200.
let bytesPerAnswer = 400.

let make = (~hostState): t => {
  hostState,
  tables: Map.make(),
  listener: {
    completed: _ => (),
    refused: (_, _) => (),
    effectFailed: _ => (),
    readAtTurnFailed: _ => (),
    arrived: () => (),
    burstStarted: _ => (),
  },
  lastStored: 0.,
  walkNumber: 1,
  runInWalk: Null.null,
  hasCallsToMake: false,
  walkNotesChanges: false,
  era: 2,
  epoch: 0,
  bringSeconds: 0.005,
  leastBatch: 0.,
  bytes: 0.,
  // 16 MB unless told otherwise.
  maxBytes: hostState->HostState.inMemoryObjectsTarget *. 160.,
  wantedIn: [],
  wantedAnswers: [],
  isReadingAnswers: false,
  cellsAtTurn: [],
  answersAtTurn: [],
  answersRunsLeftBehind: false,
  unansweredEvents: [],
  withheldCalls: [],
}

let tableOf = (rows: t, ~entityConfig: Internal.entityConfig, ~scope) =>
  rows.tables
  ->Utils.Map.getOrAdd(entityConfig, Map.make)
  ->Utils.Map.getOrAdd(scope, () => {
    entityConfig,
    scope,
    cells: Map.make(),
    cellsBefore: Map.make(),
    wanted: [],
    first: 0.,
    last: 0.,
    conditions: LoadFilter.make(
      ~filter=EntityFilter.byIds([])->EntityFilter.scoped(~table=entityConfig.table, ~scope),
      ~table=entityConfig.table,
      ~column=field => field.pgDbFieldName,
    ),
    answers: Map.make(),
    answersToUpdate: {byField: [], others: []},
    changedSinceRead: [],
    // Worth asking for until it shows otherwise.
    foundShare: 0.5,
    readsNotAtHand: 0,
  })

let forEachTable = (rows: t, f) => rows.tables->Map.forEach(byScope => byScope->Map.forEach(f))

// Memory doesn't let go of the cell for two eras.
let keepCell = (rows: t, cell: cell) =>
  if cell.era !== rows.era {
    cell.era = rows.era
    cell.table.cells->Map.set(cell.key, cell)
  }

let findCell = (rows: t, table: table, key) =>
  switch table.cells->Map.get(key) {
  | Some(_) as found => found
  | None if table.cellsBefore->Map.size > 0 =>
    let found = table.cellsBefore->Map.get(key)
    switch found {
    | Some(cell) => rows->keepCell(cell)
    | None => ()
    }
    found
  | None => None
  }

let cellOf = (rows: t, table: table, id: EntityId.t) => {
  let key = table.entityConfig.table.entityIdToKey(id)
  switch rows->findCell(table, key) {
  | Some(cell) => cell
  | None =>
    let cell = {
      table,
      key,
      id,
      idText: None,
      row: None,
      leftInWalk: 0,
      leftRow: Null.null,
      leftBy: Null.null,
      mayChangeInWalk: 0,
      runsThatMayChange: 0,
      isWritten: false,
      waiting: Null.null,
      isWanted: false,
      era: rows.era,
    }
    table.cells->Map.set(key, cell)
    rows.bytes = rows.bytes +. bytesPerCell
    cell
  }
}

// --- What runs see and change. ---

// Whether what some run left in the cell holds in the walk going on.
let isLeftInThisWalk = (rows: t, cell: cell, by: run) =>
  cell.leftInWalk === rows.walkNumber && by.status !== Dropped

// The row as the events before the run's leave it, as far as their runs got. None as long
// as only Rust or storage knows.
let rowLeftBefore = (rows: t, run: run, cell: cell) =>
  switch cell.leftBy->Null.toOption {
  | Some(by) if by.event.position < run.event.position && rows->isLeftInThisWalk(cell, by) =>
    Some(cell.leftRow)
  | _ => cell.row
  }

// The row as the run finds it, but for what it changed itself.
let rowFor = (rows: t, run: run, cell: cell) =>
  run.isAtTurn ? cell.row : rows->rowLeftBefore(run, cell)

// The same, once the run is given it: whether it is stored depends on the row from then on.
let see = (rows: t, run: run, cell: cell) => {
  let seen = rows->rowFor(run, cell)
  switch seen {
  | Some(row) if !run.isAtTurn && run->isGoingOn => run.reads = run.reads->push({cell, seen: row})
  | _ => ()
  }
  seen
}

let leaveIn = (rows: t, run: run, cell: cell, row) => {
  cell.leftInWalk = rows.walkNumber
  cell.leftRow = row
  cell.leftBy = run->Null.make
}

let write = (rows: t, run: run, cell: cell, row) => {
  switch run.writes->Null.toOption {
  | Some(writes) => writes->addWrite(cell, row)
  | None =>
    run.writes = {list: [{writtenCell: cell, writtenRow: row}], byCell: Null.null}->Null.make
  }

  // One left behind writes for itself alone.
  if run->isGoingOn || run.status === Done {
    cell.isWritten = true
    switch cell.leftBy->Null.toOption {
    | Some(by) if by.event.position > run.event.position && rows->isLeftInThisWalk(cell, by) => ()
    | _ => rows->leaveIn(run, cell, row)
    }
  }
}

// What the run left is nobody's to see any more. Or the cells would keep it in memory.
let takeBackWrites = (run: run) =>
  switch run.writes->Null.toOption {
  | Some({list}) =>
    list->Array.forEach(({writtenCell}) =>
      if writtenCell.leftBy === run->Null.make {
        writtenCell.leftBy = Null.null
      }
    )
  | None => ()
  }

// The walk passes the run: what it wrote is what the events after it see.
let leaveWrites = (rows: t, run: run) =>
  switch run.writes->Null.toOption {
  | Some({list}) =>
    list->Array.forEach(({writtenCell, writtenRow}) => rows->leaveIn(run, writtenCell, writtenRow))
  | None => ()
  }

// The walk passes the run: it may yet change what it read if it isn't over. That counts for
// as many runs as `runs`.
let noteMayChange = (rows: t, run: run, ~runs) =>
  switch run.status {
  | Running | LeftUntilItsTurn =>
    let note = (cell: cell) =>
      if cell.isWritten && (runs > 1 || run->writtenIn(cell) === None) {
        if cell.mayChangeInWalk !== rows.walkNumber {
          cell.mayChangeInWalk = rows.walkNumber
          cell.runsThatMayChange = 0
        }
        cell.runsThatMayChange = cell.runsThatMayChange + runs
      }
    run.reads->forEach(({cell}) => note(cell))
    run.waits->forEach(({what}) =>
      switch what {
      | RowOf({cell}) => note(cell)
      | RowsOf(_) | OutputOf(_) => ()
      }
    )
  | Done | Failed(_) | Stored | Dropped => ()
  }

// Whether so many runs before this point of the walk may still change some row it read.
let mayReadsChange = (rows: t, run: run, ~runs) =>
  switch run.reads->Null.toOption {
  | Some(reads) =>
    reads->Array.some(({cell}) =>
      cell.mayChangeInWalk === rows.walkNumber && cell.runsThatMayChange >= runs
    )
  | None => false
  }

let isSameRow: (option<row>, row) => bool = %raw(`(a, b) => {
  if (a === b) return true;
  if (a === undefined || a === null || b === null) return false;
  for (const field in a) if (a[field] !== b[field]) return false;
  for (const field in b) if (!(field in a)) return false;
  return true;
}`)

type point = AtTurn | InWalk

// A cell let go of hears of no change any more, and runs find another in its place.
let isLetGo = (rows: t, cell: cell) => cell.era < rows.era - 1

// Whether everything the early run read is still what it would find, its own writes
// included.
let isUnchanged = (rows: t, run: run, ~at: point) =>
  switch run.reads->Null.toOption {
  | None => true
  | Some(reads) =>
    reads->Array.every(({cell, seen}) =>
      !(rows->isLetGo(cell)) &&
      switch at {
      | AtTurn => cell.row
      | InWalk => rows->rowLeftBefore(run, cell)
      }->isSameRow(seen)
    )
  } &&
  switch run.writes->Null.toOption {
  | None => true
  | Some({list}) => list->Array.every(({writtenCell}) => !(rows->isLetGo(writtenCell)))
  } &&
  switch run.answerReads->Null.toOption {
  | None => true
  | Some(answerReads) =>
    answerReads->Array.every(({answer: {state, joined}, joinedThen}) =>
      state === Known && joined === joinedThen
    )
  }

// --- Answers to filters. ---

let singleFieldValues = (filter: EntityFilter.t) =>
  switch filter->EntityFilter.asSingleOperator {
  | Some((fieldName, "_eq", fieldValue)) => Some((fieldName, [fieldValue]))
  | Some((fieldName, "_in", fieldValue)) => Some((fieldName, fieldValue->EntityFilter.asArray))
  | Some(_) | None => None
  }

let register = ({byField, others}: answersToUpdate, answer: filterAnswer) =>
  switch answer.filter->singleFieldValues {
  | None => others->Array.push(answer)->ignore
  | Some((fieldName, values)) =>
    let {keyOf, byValue} = switch byField->Array.find(field => field.fieldName === fieldName) {
    | Some(field) => field
    | None =>
      let field = {
        fieldName,
        keyOf: EntityFilter.makeValueKey(~table=answer.answerTable.entityConfig.table, ~fieldName),
        byValue: Map.make(),
      }
      byField->Array.push(field)->ignore
      field
    }
    values->Array.forEach(value => {
      let answers = byValue->Utils.Map.getOrAdd(value->keyOf, () => [])
      if !(answers->Array.includes(answer)) {
        answers->Array.push(answer)->ignore
      }
    })
  }

let answerOf = (rows: t, table: table, filter) => {
  let schema = table.entityConfig.table
  let key = filter->EntityFilter.toString(~table=schema)
  switch table.answers->Map.get(key) {
  | Some(answer) => answer
  | None =>
    let answer = {
      answerTable: table,
      filter,
      matches: filter->EntityFilter.makeMatcher(~table=schema),
      rows: Map.make(),
      joined: 0,
      state: NotAsked,
      waitingRuns: Null.null,
      usedIn: rows.era,
    }
    table.answers->Map.set(key, answer)
    // Has every row stored from now on compared with the filter.
    table.answersToUpdate->register(answer)
    rows.bytes = rows.bytes +. bytesPerAnswer
    answer
  }
}

let join = ({rows} as answer: filterAnswer, cell: cell) => {
  let sizeBefore = rows->Map.size
  rows->Map.set(cell.key, cell)
  if rows->Map.size > sizeBefore {
    answer.joined = answer.joined + 1
  }
}

// The row changes from `before`: the answers it belongs to have it from now on, and no
// others.
let updateAnswers = (
  {byField, others}: answersToUpdate,
  cell: cell,
  ~before: option<row>,
  row: row,
) => {
  byField->Array.forEach(({fieldName, keyOf, byValue}) => {
    let valueOf = (row: option<row>) =>
      switch row {
      | Some(row) =>
        switch row->Null.toOption {
        | Some(entity) =>
          let value = entity->EntityFilter.getField(fieldName)
          value->EntityFilter.nullish ? None : Some(value->keyOf)
        | None => None
        }
      | None => None
      }
    let (valueBefore, valueNow) = (before->valueOf, Some(row)->valueOf)
    switch valueBefore {
    | Some(value) if valueBefore !== valueNow =>
      byValue
      ->Map.get(value)
      ->Option.forEach(answers =>
        answers->Array.forEach(
          answer =>
            switch row->Null.toOption {
            | Some(entity) if answer.matches(entity) => ()
            | _ => answer.rows->Map.delete(cell.key)->ignore
            },
        )
      )
    | _ => ()
    }
    switch valueNow {
    | Some(value) =>
      byValue
      ->Map.get(value)
      ->Option.forEach(answers => answers->Array.forEach(answer => answer->join(cell)))
    | None => ()
    }
  })
  others->Array.forEach(answer =>
    switch row->Null.toOption {
    | Some(entity) if answer.matches(entity) => answer->join(cell)
    | _ => answer.rows->Map.delete(cell.key)->ignore
    }
  )
}

// The answer and its rows stay in memory together.
let keepAnswer = (rows: t, answer: filterAnswer) => {
  answer.usedIn = rows.era
  answer.rows->Map.forEach(cell => rows->keepCell(cell))
}

// The rows the run gets. `written` is what it had written itself as it asked.
let rowsOf = (rows: t, run: run, answer: filterAnswer, ~written: Null.t<writes>) => {
  if answer.usedIn !== rows.era {
    rows->keepAnswer(answer)
  }
  if !run.isAtTurn && run->isGoingOn {
    run.answerReads = run.answerReads->push({answer, joinedThen: answer.joined})
  }
  let found = []
  answer.rows->Map.forEach(cell =>
    switch written->Null.toOption {
    | Some(written) if written->findWrite(cell) !== None => ()
    | _ =>
      let row = rows->see(run, cell)
      switch row->Option.flatMap(Null.toOption) {
      | Some(entity) if row === cell.row || answer.matches(entity) =>
        found->Array.push(entity)->ignore
      | _ => ()
      }
    }
  )
  switch written->Null.toOption {
  | Some({list}) =>
    list->Array.forEach(({writtenCell, writtenRow}) =>
      switch writtenRow->Null.toOption {
      | Some(entity) if writtenCell.table === answer.answerTable && answer.matches(entity) =>
        found->Array.push(entity)->ignore
      | _ => ()
      }
    )
  | None => ()
  }
  found
}

// --- Where rows come from. ---

// The runs have one more of the rows they wait for.
let rowsArrived = (rows: t, waiting: Null.t<array<run>>) =>
  waiting->forEach(run => {
    run.missing = run.missing - 1
    run.missingRows = run.missingRows - 1
    if run.missing === 0 {
      rows.listener.completed(run)
    }
  })

let fill = (rows: t, cell: cell, row) => {
  cell.row = Some(row)
  let {waiting} = cell
  cell.waiting = Null.null
  rows->rowsArrived(waiting)
}

// The id as Rust and storage take it. Throws where it can't be one of the entity.
let idTextOrThrow = (cell: cell) =>
  switch cell.idText {
  | Some(text) => text
  | None =>
    let text = cell.id->LoadFilter.idTextOrThrow(~table=cell.table.entityConfig.table)
    cell.idText = Some(text)
    text
  }

// Asking Rust for a row takes about as long as a short handler. Early runs do where it had
// so large a share lately of those not at hand here, and otherwise one time in so many, to
// tell when that changes.
let foundShareWorthAsking = 0.1
let readsPerTrial = 16
// How much one row counts in that share.
let foundShareWeight = 0.02

// Puts the row into its cell if Rust knows it, or that there is none.
let findInRust = (rows: t, cell: cell) => {
  let {table} = cell
  let {entityConfig, scope} = table
  let row = switch rows.hostState
  ->HostState.runtime
  ->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=cell->idTextOrThrow,
  ) {
  | Undefined => None
  | Null => Some(Null.null)
  | Value(values) => Some((entityConfig.table->EntityBuilder.of_)(values)->Null.make)
  }
  table.foundShare =
    table.foundShare +. ((row === None ? 0. : 1.) -. table.foundShare) *. foundShareWeight
  switch row {
  | Some(row) => rows->fill(cell, row)
  | None => ()
  }
  row !== None
}

// The same for a run that asks for the row, unless Rust hardly ever has one.
let findForRun = (rows: t, run: run, cell: cell) => {
  let {table} = cell
  table.readsNotAtHand = table.readsNotAtHand + 1
  if (
    run.isAtTurn ||
    table.foundShare >= foundShareWorthAsking ||
    mod(table.readsNotAtHand, readsPerTrial) === 0
  ) {
    rows->findInRust(cell)
  } else {
    // An id that can't be one fails the call of this run, and nothing later on.
    cell->idTextOrThrow->ignore
    false
  }
}

// Has the row brought for the run, which waits for it.
let want = (rows: t, run: run, cell: cell) => {
  if !cell.isWanted && cell.waiting === Null.null {
    run.hasAskedAnew = true
  }
  cell.waiting = cell.waiting->push(run)
  if run.isAtTurn && run->isGoingOn {
    rows.cellsAtTurn->Array.push(cell)->ignore
  } else if !cell.isWanted {
    cell.isWanted = true
    let {table} = cell
    let {position} = run.event
    if table.wanted->Array.length === 0 {
      rows.wantedIn->Array.push(table)->ignore
      table.first = position
      table.last = position
    } else if position < table.first {
      table.first = position
    } else if position > table.last {
      table.last = position
    }
    table.wanted->Array.push(cell)->ignore
  }
}

let wantAnswer = (rows: t, run: run, answer: filterAnswer) => {
  answer.waitingRuns = answer.waitingRuns->push(run)
  if answer.state === NotAsked {
    run.hasAskedAnew = true
  }
  switch answer.state {
  | NotAsked | Wanted if run.isAtTurn && run->isGoingOn =>
    answer.state = BeingRead
    rows.answersAtTurn->Array.push(answer)->ignore
  | NotAsked =>
    answer.state = Wanted
    rows.wantedAnswers->Array.push(answer)->ignore
  | Wanted | BeingRead | Known | LetGo => ()
  }
}

// Storage refused what early runs asked for, on rows an event before them may be about to
// change. Only what the run at its turn asks for is an error: it asks again.
let refuseAnswer = (rows: t, answer: filterAnswer) => {
  let {waitingRuns} = answer
  answer.waitingRuns = Null.null
  waitingRuns->forEach(run =>
    if run.isAtTurn && run->isGoingOn {
      rows->wantAnswer(run, answer)
    } else {
      rows.listener.refused(run, waitedFor =>
        switch waitedFor {
        | RowsOf({answer: refused}) => refused === answer
        | RowOf(_) | OutputOf(_) => false
        }
      )
    }
  )
}

// Reads the rows and what the filters match into the cells. What Rust answers is as of the
// batches it has by then, so a row of the running batch, or stored until the answer is
// here, wins over it.
let readFromStorage = async (rows: t, ~cells: array<cell>, ~answers: array<filterAnswer>) => {
  let {hostState, epoch} = rows
  let storage = hostState->HostState.storage
  let ids: Map.t<table, array<cell>> = Map.make()
  cells->Array.forEach(cell =>
    ids->Utils.Map.getOrAdd(cell.table, () => [])->Array.push(cell)->ignore
  )
  let filters: Map.t<string, (table, array<EntityFilter.t>)> = Map.make()
  // By table, the keys of the rows changed since the read started, and the answers it is
  // for. All others are up to date already, or get what changed once they are read.
  let byTable: Map.t<table, (Utils.Set.t<string>, answersToUpdate)> = Map.make()
  answers->Array.forEach(({answerTable: table, filter} as answer) => {
    let {entityConfig, scope} = table
    let shape =
      filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++
        scope->InMemoryStore.scopeSuffix
    let (_, group) = filters->Utils.Map.getOrAdd(shape, () => (table, []))
    group->Array.push(filter)->ignore
    let (_, ofTable) =
      byTable->Utils.Map.getOrAdd(table, () => (Utils.Set.make(), {byField: [], others: []}))
    ofTable->register(answer)
  })
  byTable->Map.forEachWithKey(((changed, ofTable), table) => {
    let {entityConfig, scope} = table
    table.changedSinceRead->Array.push(changed)->ignore
    hostState
    ->InMemoryStore.findInMemTable(~entityConfig, ~scope)
    ->Option.forEach(inMemTable =>
      inMemTable.latestChangeById->Utils.Map.forEach(
        (change, key) => {
          changed->Utils.Set.add(key)->ignore
          switch change {
          | Set({entity, entityId}) =>
            ofTable->updateAnswers(rows->cellOf(table, entityId), ~before=None, entity->Null.make)
          | Delete(_) => ()
          }
        },
      )
    )
  })

  let readBy = (table: table, filter, ~operation, ~whereSize, takeRow) => {
    let {entityConfig, scope} = table
    let read: Runtime.rowsToRead = {
      entity: entityConfig.index,
      chainId: ?(scope->Internal.chainScopeChainId),
      conditions: LoadFilter.make(
        ~filter=filter->EntityFilter.scoped(~table=entityConfig.table, ~scope),
        ~table=entityConfig.table,
        ~column=field => field.pgDbFieldName,
      ),
    }
    let takeResult = (result, time) => {
      // Read whether or not they are still wanted, which frees them in Rust.
      let entities =
        hostState
        ->HostState.runtime
        ->Storage.readRowsOrThrow(~entityConfig, ~conditions=read.conditions, result)
      hostState->HostState.recordStorageRead(
        ~storage=storage.entityStoreName(entityConfig),
        ~operation,
        ~time,
        ~whereSize,
        ~size=entities->Array.length,
      )
      () =>
        entities->Array.forEach(entity => {
          rows.bytes = rows.bytes +. bytesPerCell
          takeRow(rows->cellOf(table, entity.id->EntityId.unsafeOfString), entity->Null.make)
        })
    }
    (read, takeResult)
  }
  let fillUnknown = (cell, row) =>
    if cell.row === None {
      rows->fill(cell, row)
    }
  let answered = try {
    let byId =
      ids
      ->Map.entries
      ->Iterator.toArray
      ->Array.map(((table, cells)) =>
        table->readBy(
          EntityFilter.byIds(
            cells->Array.map(({id}) => id)->(Utils.magic: array<EntityId.t> => array<string>),
          ),
          ~operation=table.entityConfig->InMemoryStore.getByIdOperation(~scope=table.scope),
          ~whereSize=cells->Array.length,
          fillUnknown,
        )
      )
    let byFilter =
      filters
      ->Map.entries
      ->Iterator.toArray
      ->Array.flatMap(((operation, (table, group))) => {
        let (changed, ofTable) = byTable->Map.get(table)->Option.getUnsafe
        group
        ->EntityFilter.merge
        ->Array.map(filter =>
          table->readBy(
            filter,
            ~operation,
            ~whereSize=filter->EntityFilter.valuesCount,
            (cell, row) =>
              if !(changed->Utils.Set.has(cell.key)) {
                cell->fillUnknown(row)
                switch cell.row {
                | Some(row) => ofTable->updateAnswers(cell, ~before=None, row)
                | None => ()
                }
              },
          )
        )
      })
    let reads = Array.concat(byId, byFilter)
    let (results, times) = await hostState->HostState.readRows(
      reads->Array.map(((read, _)) => read),
    )
    Ok(
      reads->Array.mapWithIndex(((_, takeResult), index) =>
        takeResult(results->Array.getUnsafe(index), times->Array.getUnsafe(index))
      ),
    )
  } catch {
  | exn => Error(exn)
  }
  if epoch === rows.epoch && !(hostState->HostState.isStopped) {
    byTable->Map.forEachWithKey(((changed, _), table) =>
      table.changedSinceRead = table.changedSinceRead->Array.filter(other => other !== changed)
    )
    let answered = switch answered {
    | Ok(fillCells) =>
      fillCells->Array.forEach(fill => fill())
      cells->Array.forEach(cell => cell->fillUnknown(Null.null))
      answers->Array.forEach(answer => {
        answer.state = Known
        rows->keepAnswer(answer)
        let {waitingRuns} = answer
        answer.waitingRuns = Null.null
        rows->rowsArrived(waitingRuns)
      })
      Ok()
    | Error(_) as error =>
      answers->Array.forEach(answer => answer.state = NotAsked)
      error
    }
    rows.listener.arrived()
    answered
  } else {
    Ok()
  }
}

// Reads what the run at its event's turn asked for, now that it asked for all it can.
let readAtTurn = (rows: t) => {
  let {cellsAtTurn, answersAtTurn} = rows
  if cellsAtTurn->Array.length > 0 || answersAtTurn->Array.length > 0 {
    rows.cellsAtTurn = []
    rows.answersAtTurn = []
    rows
    ->readFromStorage(~cells=cellsAtTurn, ~answers=answersAtTurn)
    ->Promise.thenResolve(answered =>
      switch answered {
      | Ok() => ()
      | Error(exn) => rows.listener.readAtTurnFailed(exn)
      }
    )
    ->ignore
  }
}

// One read of filters for early runs at a time: many small ones would take the connections
// that the run at its turn needs.
let rec readWantedAnswers = (rows: t) =>
  if !rows.isReadingAnswers {
    let answers = rows.wantedAnswers->Array.filter(({state}) => state === Wanted)
    rows.wantedAnswers = []
    if answers->Utils.Array.notEmpty {
      let {epoch} = rows
      rows.isReadingAnswers = true
      answers->Array.forEach(answer => answer.state = BeingRead)
      rows
      ->readFromStorage(~cells=[], ~answers)
      ->Promise.thenResolve(answered =>
        if epoch === rows.epoch {
          rows.isReadingAnswers = false
          switch answered {
          | Ok() => ()
          | Error(_) =>
            answers->Array.forEach(answer => rows->refuseAnswer(answer))
            rows->readAtTurn
          }
          rows->readWantedAnswers
        }
      )
      ->ignore
    }
  }

// Tells Rust which rows early runs want, how far the events are stored and whether more
// events run early.
let rec handOver = (rows: t, ~runsAhead) => {
  let {hostState, wantedIn, epoch, lastStored} = rows
  rows.wantedIn = []
  rows->readWantedAnswers
  let clock = hostState->HostState.clock
  let askedAt = clock->Clock.readTimeRef
  let wanted = wantedIn->Array.map((
    {entityConfig, scope, wanted, first, last, conditions} as table,
  ): Runtime.wantedRows => {
    table.wanted = []
    {
      read: hostState->HostState.nextBringing((~isRefused) =>
        if epoch === rows.epoch && !(hostState->HostState.isStopped) {
          rows.bringSeconds =
            rows.bringSeconds +. (clock->Clock.secondsSince(askedAt) -. rows.bringSeconds) *. 0.1
          rows->takeBrought(wanted, ~isRefused)
        }
      ),
      // Batches that overtook others leave events before the last stored one that are yet
      // to be handled. Rust lets go of rows no event past it wants.
      position: Math.max(first, lastStored +. 1.),
      wantedUntil: Math.max(last, lastStored +. 1.),
      entity: entityConfig.index,
      chainId: ?(scope->Internal.chainScopeChainId),
      conditions,
      ids: wanted
      ->Array.map(idTextOrThrow)
      ->Array.join("\x00"),
    }
  })
  hostState->HostState.runtime->Runtime.lookAhead(~front=lastStored, ~runsAhead, wanted)
}

// The read of these rows is over. `receive` filled those that are the newest.
and takeBrought = (rows: t, cells: array<cell>, ~isRefused) => {
  cells->Array.forEach(cell => cell.isWanted = false)
  cells->Array.forEach(cell =>
    // Some came as a batch changed them or others.
    if cell.row === None && cell.waiting !== Null.null && (isRefused || !(rows->findInRust(cell))) {
      let {waiting} = cell
      cell.waiting = Null.null
      waiting->forEach(run =>
        if run.isAtTurn && run->isGoingOn {
          // It asked storage on its own.
          cell.waiting = cell.waiting->push(run)
        } else if isRefused {
          rows.listener.refused(
            run,
            waitedFor =>
              switch waitedFor {
              | RowOf({cell: refused}) => refused === cell
              | RowsOf(_) | OutputOf(_) => false
              },
          )
        } else {
          rows->want(run, cell)
        }
      )
    }
  )
  if rows.wantedIn->Utils.Array.notEmpty {
    rows->handOver(~runsAhead=GoOn)
  }
  rows.listener.arrived()
}

// Fills the cells that hold no row yet. One that does was changed since, or read as well.
let receive = (
  rows: t,
  table: table,
  {batch, rows: result, bytes, outdated, missing}: Runtime.newestRows,
) => {
  let {hostState} = rows
  let {entityConfig} = table
  // Read whether or not they are still the newest, which frees them in Rust.
  let entities =
    hostState
    ->HostState.runtime
    ->Storage.readRowsOrThrow(~entityConfig, ~conditions=table.conditions, result)
  if batch >= rows.leastBatch && !(hostState->HostState.isStopped) {
    rows.bytes = rows.bytes +. bytes
    let {entityIdToKey} = entityConfig.table
    let fillUnknown = (key, row) =>
      switch rows->findCell(table, key) {
      | Some({row: None} as cell) => rows->fill(cell, row)
      | Some(_) | None => ()
      }
    let outdated = Set.fromArray(outdated)
    entities->Array.forEachWithIndex((entity, place) =>
      if !(outdated->Set.has(place)) {
        fillUnknown(entity.id->EntityId.unsafeOfString->entityIdToKey, entity->Null.make)
      }
    )

    // An id of bytes has another key than its text.
    if entityIdToKey !== Table.bytesEntityIdToKey {
      missing->Array.forEach(id => fillUnknown(id, Null.null))
    }
    rows.listener.arrived()
  }
}

// --- What becomes of them. ---

// The run's changes are the batch's from now on, and what every run finds.
let store = (rows: t, {writes, event: {chainId, block}} as run: run) =>
  switch writes->Null.toOption {
  | None => ()
  | Some({list}) =>
    list->Array.forEach(({writtenCell: cell, writtenRow: row}) => {
      let {table} = cell
      if table.answers->Map.size > 0 {
        rows->keepCell(cell)
        table.answersToUpdate->updateAnswers(cell, ~before=cell.row, row)
        table.changedSinceRead->Array.forEach(changed => changed->Utils.Set.add(cell.key)->ignore)
      }
      rows->fill(cell, row)
      if cell.leftBy === run->Null.make {
        // Or the cell would keep the run in memory.
        cell.leftBy = Null.null
      }
      let {id: entityId} = cell
      rows.hostState
      ->InMemoryStore.getInMemTable(~entityConfig=table.entityConfig, ~scope=table.scope)
      ->InMemoryTable.Entity.set(
        cell.key,
        switch row->Null.toOption {
        | Some(entity) => Set({entityId, entity, chainId, block})
        | None => Delete({entityId, chainId, block})
        },
      )
    })
  }

// `lastBatch` changed rows, which take `changedBytes`. Lets go of what nothing used lately
// once it is too much.
let afterBatch = (rows: t, ~lastBatch, ~changedBytes) => {
  rows.bytes = rows.bytes +. changedBytes
  if rows.bytes > rows.maxBytes {
    rows.bytes = 0.
    rows.leastBatch = lastBatch
    rows.era = rows.era + 1
    rows->forEachTable(table => {
      let {cells, cellsBefore, answers} = table
      table.cellsBefore = cells
      table.cells = Map.make()
      let keepUsed = (cell: cell) =>
        switch cell.leftBy->Null.toOption {
        | Some({status: Running | LeftUntilItsTurn | Done}) => rows->keepCell(cell)
        | _ if cell.isWanted || cell.waiting !== Null.null => rows->keepCell(cell)
        | _ => ()
        }
      cellsBefore->Map.forEach(keepUsed)
      cells->Map.forEach(keepUsed)

      table.answers = Map.make()
      table.answersToUpdate = {byField: [], others: []}
      answers->Map.forEachWithKey((answer, key) => {
        if answer.state !== Known {
          rows->keepAnswer(answer)
        }
        if answer.usedIn >= rows.era - 1 {
          table.answers->Map.set(key, answer)
          table.answersToUpdate->register(answer)
        } else {
          answer.state = LetGo
          answer.rows->Map.clear
        }
      })
    })
  }
}

// The event is over. What its runs left behind wait for can't be let go of: any event to
// come may await a promise one of them keeps outside the handler, though the run that was
// stored never asked for it.
let leaveEvent = (rows: t, event: event) =>
  if event.unanswered !== Null.null {
    rows.unansweredEvents->Array.push(event)->ignore
  }

// Keeps what a run left behind waits for until its event is over. Mostly the rows are at
// hand by then, as the run that is stored asked for the same.
let leaveUnanswered = (rows: t, {askedBy: {event}} as wait: wait) => {
  event.unanswered = event.unanswered->push(wait)
  if event.run === Null.null || rows.answersRunsLeftBehind {
    rows->leaveEvent(event)
  }
}

// A rollback changed rows. Nothing read before it is of any use, and as long as it isn't
// over, nothing read is. What runs left behind still wait for is asked again once needed.
let startRollback = (rows: t) => {
  let askAgain = (run: run) => {
    let {waits} = run
    run.waits = Null.null
    run.missing = run.missing - run.missingRows
    run.missingRows = 0
    waits->forEach(wait =>
      switch wait.what {
      | OutputOf(_) => run.waits = run.waits->push(wait)
      | RowOf(_) | RowsOf(_) => rows->leaveUnanswered(wait)
      }
    )
  }
  rows.bytes = 0.
  rows.leastBatch = infinity
  rows.era = rows.era + 2
  rows.epoch = rows.epoch + 1
  rows.wantedIn = []
  rows.wantedAnswers = []
  rows.isReadingAnswers = false
  rows.cellsAtTurn = []
  rows.answersAtTurn = []
  rows->forEachTable(table => {
    table.cells->Map.forEach(({waiting}) => waiting->forEach(askAgain))
    table.cellsBefore->Map.forEach(({waiting}) => waiting->forEach(askAgain))
    table.answers->Map.forEach(answer => {
      answer.waitingRuns->forEach(askAgain)
      answer.state = LetGo
    })
    table.cells = Map.make()
    table.cellsBefore = Map.make()
    table.wanted = []
    table.answers = Map.make()
    table.answersToUpdate = {byField: [], others: []}
    table.changedSinceRead = []
  })
}

let afterRollback = (rows: t, ~lastBatch) => rows.leastBatch = lastBatch
let isRollingBack = (rows: t) => rows.leastBatch === infinity

// Whether what the run asks for after it was left behind is brought for it.
let goesOnLeftBehind = (rows: t, {event}: run) =>
  (rows.answersRunsLeftBehind || event.run === Null.null) && !(rows->isRollingBack)
