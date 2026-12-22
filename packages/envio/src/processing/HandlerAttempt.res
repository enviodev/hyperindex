// One run of a handler against the rows its batch holds. What the run would
// change (entity writes, deliveries, log lines) is held until the batch keeps
// it, in event order.
//
// Most runs go in that order, so nothing they read can go stale. One started
// ahead of it, for its waiting to overlap other runs', is kept only if no run
// kept since it started wrote what it read, and is run again otherwise.
//
// A handler can run more than once per event, so a run allocates only what it
// uses.

// A row a run asked for and the batch doesn't hold.
type miss =
  | ById({entityConfig: Internal.entityConfig, scope: Internal.chainScope, entityId: EntityId.t})
  | ByFilter({
      entityConfig: Internal.entityConfig,
      scope: Internal.chainScope,
      filter: EntityFilter.t,
    })

type write = {
  table: InMemoryTable.Entity.t,
  entityKey: string,
  change: Change.t<Internal.entity>,
}

type rec t = {
  // Its event's place in the batch.
  position: int,
  isInOrder: bool,
  // How many runs the batch had kept when this one started.
  startedAt: int,
  // context.isPreload: true in the first run of an event.
  isPreload: bool,
  // It read context.isPreload as true and may have skipped work for it, so
  // the batch runs the event again rather than keep it.
  mutable readIsPreload: bool,
  // Every row it read by id, held or not: its table and key, side by side.
  // Of a run started ahead only.
  mutable readTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable readKeys: Null.t<array<string>>,
  // Every table it filtered with getWhere.
  mutable filteredTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable writes: Null.t<array<write>>,
  // What else it holds until kept, in order: deliveries, recorded effect
  // calls.
  mutable onKeep: Null.t<array<unit => unit>>,
  // The log lines it holds, in order.
  mutable heldLines: Null.t<array<unit => unit>>,
  // The run in order waits for something, so its lines are printed at once.
  mutable printsLines: bool,
  rows: rows,
  // Started ahead, it called an effect that failed: its `context` no longer
  // works.
  mutable isAborted: bool,
  // Started ahead, it went on using its `context` after it resolved: the run
  // in order is to say so.
  mutable hasLeaked: bool,
  // Set aside for a run again: nothing it does from then on counts.
  mutable isAbandoned: bool,
  mutable isKept: bool,
}
// How a run gets the rows its batch doesn't hold yet.
and rows = {
  // Null once the batch holds what the run missed; what to wait for until
  // then otherwise.
  bring: (t, miss) => Null.t<promise<unit>>,
  // The read bringing every row a filter matches, while it is in flight: the
  // filter's index is not complete before.
  filterPending: (~table: InMemoryTable.Entity.t, ~filterKey: string) => option<promise<unit>>,
  // The run calls something that takes its time: an effect with no output in
  // memory.
  noteWait: t => unit,
}

let make = (~position, ~isInOrder, ~startedAt, ~isPreload, ~rows): t => {
  position,
  isInOrder,
  startedAt,
  isPreload,
  readIsPreload: false,
  rows,
  readTables: Null.null,
  readKeys: Null.null,
  filteredTables: Null.null,
  writes: Null.null,
  onKeep: Null.null,
  heldLines: Null.null,
  // Nothing sets such a run aside.
  printsLines: isInOrder && !isPreload,
  isAborted: false,
  hasLeaked: false,
  isAbandoned: false,
  isKept: false,
}

let push = (array: Null.t<array<'a>>, value: 'a) =>
  switch array->Null.toOption {
  | Some(array) =>
    array->Array.push(value)->ignore
    array->Null.make
  | None => [value]->Null.make
  }

let forEach = (array: Null.t<array<'a>>, f) =>
  switch array->Null.toOption {
  | Some(array) => array->Array.forEach(f)
  | None => ()
  }

// A read of a run set aside, which never answers. A new promise for every
// read, so the run is garbage once nothing else holds it: one shared promise
// would keep every such run waiting on it alive.
let never = (): promise<'a> => Promise.make((_, _) => ())

let read = (attempt: t, ~table, ~entityKey) =>
  if !attempt.isInOrder {
    attempt.readTables = attempt.readTables->push(table)
    attempt.readKeys = attempt.readKeys->push(entityKey)
  }

let filtered = (attempt: t, ~table) =>
  if !attempt.isInOrder {
    attempt.filteredTables = attempt.filteredTables->push(table)
  }

// The run's own write of a row, which its own reads see: the latest one.
let ownRow = (attempt: t, ~table, ~entityKey): option<option<Internal.entity>> =>
  switch attempt.writes->Null.toOption {
  | Some(writes) =>
    writes
    ->Array.findLast(write => write.table === table && write.entityKey === entityKey)
    ->Option.map(({change}) => change->InMemoryTable.Entity.mapChangeToEntity)
  | None => None
  }

let wroteTable = (attempt: t, ~table) =>
  switch attempt.writes->Null.toOption {
  | Some(writes) => writes->Array.some(write => write.table === table)
  | None => false
  }

// The run's latest change of every row of `table` it wrote, by key: a
// change, since a deleted row has no entity to hold.
let ownChangesOf = (attempt: t, ~table) => {
  let changes = Dict.make()
  attempt.writes->forEach(write =>
    if write.table === table {
      changes->Dict.set(write.entityKey, write.change)
    }
  )
  changes
}

let write = (attempt: t, write) => attempt.writes = attempt.writes->push(write)

// Runs `apply` now if the run is kept, when the batch keeps it otherwise, and
// never for a run set aside.
let onKeep = (attempt: t, apply: unit => unit) =>
  if attempt.isKept {
    apply()
  } else if !attempt.isAbandoned {
    attempt.onKeep = attempt.onKeep->push(apply)
  }

// Prints the lines the run held, and those to come at once: the run counts, or
// has long enough to go for its lines to be of use now.
let printLines = (attempt: t) => {
  attempt.printsLines = true
  attempt.heldLines->forEach(print => print())
  attempt.heldLines = Null.null
}

// Takes a line of a run that may be set aside, to print it when the run is
// not. False for one to print at once.
let holdLine = (attempt: t, print: unit => unit) =>
  if attempt.printsLines || attempt.isAbandoned {
    false
  } else {
    attempt.heldLines = attempt.heldLines->push(print)
    true
  }

// What context.isPreload reads in the run.
let readIsPreload = (attempt: t) => {
  if attempt.isPreload {
    attempt.readIsPreload = true
  }
  attempt.isPreload
}

// The batch can keep the run: it ran as a run in order would have, and no run
// kept since it started wrote what it read.
let isValid = (attempt: t) => {
  let startedAt = attempt.startedAt
  let isValid = ref(!attempt.readIsPreload && !attempt.isAborted && !attempt.hasLeaked)
  switch (attempt.readTables->Null.toOption, attempt.readKeys->Null.toOption) {
  | (Some(tables), Some(keys)) =>
    let index = ref(0)
    while isValid.contents && index.contents < tables->Array.length {
      let table: InMemoryTable.Entity.t = tables->Array.getUnsafe(index.contents)
      switch table.keptAt->Utils.Map.get(keys->Array.getUnsafe(index.contents)) {
      | Some(at) if at >= startedAt => isValid := false
      | _ => ()
      }
      index := index.contents + 1
    }
  | _ => ()
  }
  attempt.filteredTables->forEach((table: InMemoryTable.Entity.t) =>
    if table.tableKeptAt >= startedAt {
      isValid := false
    }
  )
  isValid.contents
}

// Keeps the run, the batch having kept `kept` before it. `isTracked`: some run
// started ahead may have read what this one writes.
let keep = (attempt: t, ~kept, ~isTracked) => {
  attempt.isKept = true
  attempt.writes->forEach(({table, entityKey, change}) => {
    table->InMemoryTable.Entity.set(change)
    if isTracked {
      table.keptAt->Utils.Map.set(entityKey, kept)->ignore
      table.tableKeptAt = kept
    }
  })
  attempt->printLines
  attempt.onKeep->forEach(apply => apply())
  attempt.onKeep = Null.null
}
