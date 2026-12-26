// The rows runs of handlers read and write, each in one cell from the first time some
// run asks for it until there are too many, and the answers to what they filter by.
// Rust keeps rows between batches; storage has the rest.
//
// A run at its event's turn sees the rows as the events before it left them. An early run
// sees what those are about to leave, as far as their runs got: `walk` goes over the
// events in order, and each leaves in the cells what it wrote.

open HandlerRun

// What goes on with the runs.
type listener = {
  // All the run waits for is there.
  completed: run => unit,
  // It never will be for this run.
  refused: run => unit,
  readAtTurnFailed: exn => unit,
  // Something came that there may be more to do with.
  arrived: unit => unit,
  // The run asked for something not at hand, and may ask for more.
  goStarted: run => unit,
}

type t = {
  hostState: HostState.t,
  tables: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  mutable listener: listener,
  // The furthest position of an event stored.
  mutable front: float,
  // The number of the latest walk.
  mutable walk: int,
  // The run the walk goes on with now.
  mutable walked: Null.t<run>,
  // An early run called an effect. Until then it doesn't matter which rows may change.
  mutable hasCalledEffects: bool,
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
  mutable wantedAnswers: array<answer>,
  mutable isReadingAnswers: bool,
  mutable cellsAtTurn: array<cell>,
  mutable answersAtTurn: array<answer>,
}

// Of a cell or an answer, beside its rows.
let bytesPerCell = 200.
let bytesPerAnswer = 400.

let make = (~hostState): t => {
  hostState,
  tables: Map.make(),
  listener: {
    completed: _ => (),
    refused: _ => (),
    readAtTurnFailed: _ => (),
    arrived: () => (),
    goStarted: _ => (),
  },
  front: 0.,
  walk: 1,
  walked: Null.null,
  hasCalledEffects: false,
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
}

let tableOf = (rows: t, ~entityConfig: Internal.entityConfig, ~scope) => {
  let byScope = switch rows.tables->Map.get(entityConfig) {
  | Some(byScope) => byScope
  | None =>
    let byScope = Map.make()
    rows.tables->Map.set(entityConfig, byScope)
    byScope
  }
  switch byScope->Map.get(scope) {
  | Some(table) => table
  | None =>
    let table = {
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
      answersByField: [],
      otherAnswers: [],
      changedSinceRead: [],
      foundShare: 0.5,
      lookups: 0,
    }
    byScope->Map.set(scope, table)
    table
  }
}

let forEachTable = (rows: t, f) => rows.tables->Map.forEach(byScope => byScope->Map.forEach(f))

let use = (rows: t, cell: cell) =>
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
    | Some(cell) => rows->use(cell)
    | None => ()
    }
    found
  | None => None
  }

let toRow = (entity: option<Internal.entity>): row =>
  switch entity {
  | Some(entity) => entity->Null.make
  | None => Null.null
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
      // Rust doesn't have the running batch's changes.
      row: switch rows.hostState->InMemoryStore.findInMemTable(
        ~entityConfig=table.entityConfig,
        ~scope=table.scope,
      ) {
      | Some(changed) =>
        changed
        ->InMemoryTable.Entity.latestChange(key)
        ->Option.map(change => change->InMemoryTable.Entity.mapChangeToEntity->toRow)
      | None => None
      },
      walk: 0,
      left: Null.null,
      leftBy: Null.null,
      mayChangeWalk: 0,
      mayChange: 0,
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

// The row as the run finds it, but for what it changed itself. None as long as only Rust
// or storage knows.
let see = (rows: t, run: run, cell: cell) =>
  if run.isAtTurn {
    cell.row
  } else {
    let seen = switch cell.leftBy->Null.toOption {
    | Some({status, event: {position}})
      if cell.walk === rows.walk && position < run.event.position && status !== Dropped =>
      Some(cell.left)
    | _ => cell.row
    }
    switch seen {
    | Some(row) => run.reads = run.reads->push({cell, seen: row})
    | None => ()
    }
    seen
  }

let leaveIn = (rows: t, run: run, cell: cell, row) => {
  cell.walk = rows.walk
  cell.left = row
  cell.leftBy = run->Null.make
}

let write = (rows: t, run: run, cell: cell, row) => {
  switch run.writes->Null.toOption {
  | Some(writes) => writes->addWrite(cell, row)
  | None => run.writes = {list: [{writtenCell: cell, to_: row}], byCell: Null.null}->Null.make
  }
  cell.isWritten = true
  switch cell.leftBy->Null.toOption {
  | Some({status, event: {position}})
    if cell.walk === rows.walk && position > run.event.position && status !== Dropped => ()
  | _ => rows->leaveIn(run, cell, row)
  }
}

// The walk passes the run: what it wrote is what the events after it see.
let leave = (rows: t, run: run) =>
  switch run.writes->Null.toOption {
  | Some({list}) =>
    list->Array.forEach(({writtenCell, to_}) => rows->leaveIn(run, writtenCell, to_))
  | None => ()
  }

// The walk passes a run that isn't over: it may yet change what it read, for as many
// runs as `by`.
let noteUnsettled = (rows: t, run: run, ~by=1) =>
  switch run.status {
  | Running | StoppedAtMiss =>
    run.reads->forEach(({cell}) =>
      if cell.isWritten && (by > 1 || run->writtenIn(cell) === None) {
        if cell.mayChangeWalk !== rows.walk {
          cell.mayChangeWalk = rows.walk
          cell.mayChange = 0
        }
        cell.mayChange = cell.mayChange + by
      }
    )
  | Done | Failed(_) | Stored | Dropped => ()
  }

// Whether so many runs before this point of the walk may still change some row it read.
let isUnsettled = (rows: t, run: run, ~by) =>
  switch run.reads->Null.toOption {
  | Some(reads) =>
    reads->Array.some(({cell}) => cell.mayChangeWalk === rows.walk && cell.mayChange >= by)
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

// Whether everything the early run read is still what it would find.
let isUnchanged = (rows: t, run: run, ~at: point) => {
  let reads = switch run.reads->Null.toOption {
  | None => true
  | Some(reads) =>
    reads->Array.every(({cell, seen}) => {
      let now = switch (at, cell.leftBy->Null.toOption) {
      | (InWalk, Some({status, event: {position}}))
        if cell.walk === rows.walk && position < run.event.position && status !== Dropped =>
        Some(cell.left)
      | _ => cell.row
      }
      // A cell let go of hears of no change any more.
      cell.era >= rows.era - 1 && now->isSameRow(seen)
    })
  }
  reads &&
  switch run.answerReads->Null.toOption {
  | None => true
  | Some(answerReads) =>
    answerReads->Array.every(({answer: {state, joined}, joinedThen}) =>
      state === Known && joined === joinedThen
    )
  }
}

// --- Answers to filters. ---

let singleFieldValues = (filter: EntityFilter.t) =>
  switch filter->EntityFilter.asSingleOperator {
  | Some((fieldName, "_eq", fieldValue)) => Some((fieldName, [fieldValue]))
  | Some((fieldName, "_in", fieldValue)) => Some((fieldName, fieldValue->EntityFilter.asArray))
  | Some(_) | None => None
  }

// Has every row stored from now on compared with the filter.
let register = (table: table, answer: answer) =>
  switch answer.filter->singleFieldValues {
  | None => table.otherAnswers->Array.push(answer)->ignore
  | Some((fieldName, values)) =>
    let {keyOf, byValue} = switch table.answersByField->Array.find(field =>
      field.fieldName === fieldName
    ) {
    | Some(field) => field
    | None =>
      let field = {
        fieldName,
        keyOf: EntityFilter.makeValueKey(~table=table.entityConfig.table, ~fieldName),
        byValue: Map.make(),
      }
      table.answersByField->Array.push(field)->ignore
      field
    }
    values->Array.forEach(value => {
      let value = value->keyOf
      switch byValue->Map.get(value) {
      | Some(answers) if answers->Array.includes(answer) => ()
      | Some(answers) => answers->Array.push(answer)->ignore
      | None => byValue->Map.set(value, [answer])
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
      of_: table,
      filter,
      matches: filter->EntityFilter.makeMatcher(~table=schema),
      rows: Map.make(),
      joined: 0,
      state: NotAsked,
      waitingRuns: Null.null,
      usedIn: rows.era,
    }
    table.answers->Map.set(key, answer)
    table->register(answer)
    rows.bytes = rows.bytes +. bytesPerAnswer
    answer
  }
}

let join = (answer: answer, cell: cell) =>
  if !(answer.rows->Map.has(cell.key)) {
    answer.rows->Map.set(cell.key, cell)
    answer.joined = answer.joined + 1
  }

// The row changes from `before`: the answers it belongs to have it from now on, and no
// others.
let updateAnswers = (table: table, cell: cell, ~before: option<row>, row: row) => {
  table.answersByField->Array.forEach(({fieldName, keyOf, byValue}) => {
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
    let (was, is) = (before->valueOf, Some(row)->valueOf)
    switch was {
    | Some(value) if was !== is =>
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
    switch is {
    | Some(value) =>
      byValue
      ->Map.get(value)
      ->Option.forEach(answers => answers->Array.forEach(answer => answer->join(cell)))
    | None => ()
    }
  })
  table.otherAnswers->Array.forEach(answer =>
    switch row->Null.toOption {
    | Some(entity) if answer.matches(entity) => answer->join(cell)
    | _ => answer.rows->Map.delete(cell.key)->ignore
    }
  )
}

// The answer and its rows stay in memory together.
let useAnswer = (rows: t, answer: answer) => {
  answer.usedIn = rows.era
  answer.rows->Map.forEach(cell => rows->use(cell))
}

// The rows the run gets. `written` is what it had written itself as it asked.
let rowsOf = (rows: t, run: run, answer: answer, ~written: Null.t<writes>) => {
  if answer.usedIn !== rows.era {
    rows->useAnswer(answer)
  }
  if !run.isAtTurn {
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
    list->Array.forEach(({writtenCell, to_}) =>
      switch to_->Null.toOption {
      | Some(entity) if writtenCell.table === answer.of_ && answer.matches(entity) =>
        found->Array.push(entity)->ignore
      | _ => ()
      }
    )
  | None => ()
  }
  found
}

// --- Where rows come from. ---

let land = (rows: t, waiting: Null.t<array<run>>) =>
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
  rows->land(waiting)
}

// Puts the row into its cell if Rust knows it, or that there is none.
let findInRust = (rows: t, cell: cell) => {
  let {table} = cell
  let {entityConfig, scope} = table
  let row = switch rows.hostState
  ->HostState.runtime
  ->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=cell.id->LoadFilter.idTextOrThrow(~table=entityConfig.table),
    ~wantedUntil=0.,
  ) {
  | Undefined => None
  | Null => Some(Null.null)
  | Value(values) => Some((entityConfig.table->EntityBuilder.of_)(values)->Null.make)
  }
  table.foundShare = table.foundShare +. ((row === None ? 0. : 1.) -. table.foundShare) *. 0.02
  switch row {
  | Some(row) => rows->fill(cell, row)
  | None => ()
  }
  row !== None
}

// Asking Rust takes about as long as a short handler, so where it hardly ever has a row,
// an early run asks for one in 16.
let isWorthFinding = (run: run, {table}: cell) => {
  table.lookups = table.lookups + 1
  run.isAtTurn || table.foundShare >= 0.1 || mod(table.lookups, 16) === 0
}

// Has the row brought for the run, which waits for it.
let want = (rows: t, run: run, cell: cell) => {
  if !cell.isWanted && cell.waiting === Null.null {
    run.hasAskedAnew = true
  }
  cell.waiting = cell.waiting->push(run)
  if run.isAtTurn {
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

let wantAnswer = (rows: t, run: run, answer: answer) => {
  answer.waitingRuns = answer.waitingRuns->push(run)
  if answer.state === NotAsked {
    run.hasAskedAnew = true
  }
  switch answer.state {
  | NotAsked | Wanted if run.isAtTurn =>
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
let refuseAnswer = (rows: t, answer: answer) => {
  let {waitingRuns} = answer
  answer.waitingRuns = Null.null
  waitingRuns->forEach(run =>
    run.isAtTurn ? rows->wantAnswer(run, answer) : rows.listener.refused(run)
  )
}

// Reads the rows and what the filters match into the cells. What Rust answers is as of the
// batches it has by then, so a row of the running batch, or stored until the answer is
// here, wins over it.
let readFromStorage = async (rows: t, ~cells: array<cell>, ~answers: array<answer>) => {
  let {hostState, epoch} = rows
  let storage = hostState->HostState.storage
  let ids: Map.t<table, array<cell>> = Map.make()
  cells->Array.forEach(cell =>
    switch ids->Map.get(cell.table) {
    | Some(group) => group->Array.push(cell)->ignore
    | None => ids->Map.set(cell.table, [cell])
    }
  )
  let filters: Map.t<string, (table, array<EntityFilter.t>)> = Map.make()
  let changedOf: Map.t<table, Utils.Set.t<string>> = Map.make()
  answers->Array.forEach(({of_: table, filter}) => {
    let {entityConfig, scope} = table
    let shape =
      filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++
        scope->InMemoryStore.scopeSuffix
    switch filters->Map.get(shape) {
    | Some((_, group)) => group->Array.push(filter)->ignore
    | None => filters->Map.set(shape, (table, [filter]))
    }
    if !(changedOf->Map.has(table)) {
      let changed = Utils.Set.make()
      changedOf->Map.set(table, changed)
      table.changedSinceRead->Array.push(changed)->ignore
      hostState
      ->InMemoryStore.findInMemTable(~entityConfig, ~scope)
      ->Option.forEach(inMemTable =>
        inMemTable.latestChangeById->Utils.Map.forEach(
          (change, key) => {
            changed->Utils.Set.add(key)->ignore
            switch change->InMemoryTable.Entity.mapChangeToEntity {
            | Some(entity) =>
              table->updateAnswers(
                rows->cellOf(table, change->Change.getEntityId),
                ~before=None,
                entity->Null.make,
              )
            | None => ()
            }
          },
        )
      )
    }
  })

  let readBy = (table: table, filter, ~operation, ~whereSize, land) => {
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
    let landAll = (result, time) => {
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
          land(rows->cellOf(table, entity.id->EntityId.unsafeOfString), entity->Null.make)
        })
    }
    (read, landAll)
  }
  let fillUnknown = (cell, row) =>
    if cell.row === None {
      rows->fill(cell, row)
    }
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
      let changed = changedOf->Map.get(table)->Option.getUnsafe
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
              | Some(row) => table->updateAnswers(cell, ~before=None, row)
              | None => ()
              }
            },
        )
      )
    })
  let reads = Array.concat(byId, byFilter)
  let answered = try {
    let (results, times) = await hostState->HostState.readRows(
      reads->Array.map(((read, _)) => read),
    )
    Ok(
      reads->Array.mapWithIndex(((_, landAll), index) =>
        landAll(results->Array.getUnsafe(index), times->Array.getUnsafe(index))
      ),
    )
  } catch {
  | exn => Error(exn)
  }
  if epoch === rows.epoch && !(hostState->HostState.isStopped) {
    changedOf->Map.forEachWithKey((changed, table) =>
      table.changedSinceRead = table.changedSinceRead->Array.filter(other => other !== changed)
    )
    let answered = switch answered {
    | Ok(lands) =>
      lands->Array.forEach(land => land())
      cells->Array.forEach(cell => cell->fillUnknown(Null.null))
      answers->Array.forEach(answer => {
        answer.state = Known
        rows->useAnswer(answer)
        let {waitingRuns} = answer
        answer.waitingRuns = Null.null
        rows->land(waitingRuns)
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
  let {hostState, wantedIn, epoch, front} = rows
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
      // Batches that overtook others leave events behind the front that are yet to be
      // handled. Rust lets go of rows no event past it wants.
      position: Math.max(first, front +. 1.),
      wantedUntil: Math.max(last, front +. 1.),
      entity: entityConfig.index,
      chainId: ?(scope->Internal.chainScopeChainId),
      conditions,
      ids: wanted
      ->Array.map(({id}) => id->LoadFilter.idTextOrThrow(~table=entityConfig.table))
      ->Array.join("\x00"),
    }
  })
  hostState->HostState.runtime->Runtime.lookAhead(~front, ~runsAhead, wanted)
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
        if run.isAtTurn {
          // It asked storage on its own.
          cell.waiting = cell.waiting->push(run)
        } else if isRefused {
          rows.listener.refused(run)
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
    list->Array.forEach(({writtenCell, to_: row}) => {
      let {table} = writtenCell
      // Memory may have let go of the cell since, and others use another.
      let cell = writtenCell.era < rows.era - 1 ? rows->cellOf(table, writtenCell.id) : writtenCell
      if table.answers->Map.size > 0 {
        rows->use(cell)
        table->updateAnswers(cell, ~before=cell.row, row)
        table.changedSinceRead->Array.forEach(changed => changed->Utils.Set.add(cell.key)->ignore)
      }
      rows->fill(cell, row)
      if writtenCell.leftBy === run->Null.make {
        // Or the cell would keep the run in memory.
        writtenCell.leftBy = Null.null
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
        | Some({status: Running | StoppedAtMiss | Done}) => rows->use(cell)
        | _ if cell.isWanted || cell.waiting !== Null.null => rows->use(cell)
        | _ => ()
        }
      cellsBefore->Map.forEach(keepUsed)
      cells->Map.forEach(keepUsed)

      table.answers = Map.make()
      table.answersByField = []
      table.otherAnswers = []
      answers->Map.forEachWithKey((answer, key) => {
        if answer.state !== Known {
          rows->useAnswer(answer)
        }
        if answer.usedIn >= rows.era - 1 {
          table.answers->Map.set(key, answer)
          table->register(answer)
        } else {
          answer.state = LetGo
          answer.rows->Map.clear
        }
      })
    })
  }
}

// A rollback changed rows. Nothing read before it is of any use, and as long as it isn't
// over, nothing read is.
let startRollback = (rows: t) => {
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
    table.answers->Map.forEach(answer => answer.state = LetGo)
    table.cells = Map.make()
    table.cellsBefore = Map.make()
    table.wanted = []
    table.answers = Map.make()
    table.answersByField = []
    table.otherAnswers = []
    table.changedSinceRead = []
  })
}

let afterRollback = (rows: t, ~lastBatch) => rows.leastBatch = lastBatch
