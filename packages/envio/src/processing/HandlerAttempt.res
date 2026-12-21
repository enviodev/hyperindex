// One run of a handler against the rows its batch holds. A read of a row the
// batch doesn't hold waits while the batch reads it from Rust, together with
// every other row its runs missed meanwhile, and the run goes on. What a run would change (entity
// writes, deliveries, log lines) is held until the batch keeps it, which it
// does in event order: as it is, when no run kept since it started wrote what
// it read, and after running it again on what is kept otherwise.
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

// How a run gets the rows its batch doesn't hold yet.
type rows = {
  // Resolves once the batch holds the row.
  wait: miss => promise<unit>,
  // The read bringing every row a filter matches, while it is in flight:
  // its index is not complete before.
  filterPending: (~table: InMemoryTable.Entity.t, ~filterKey: string) => option<promise<unit>>,
}

type write = {
  table: InMemoryTable.Entity.t,
  entityKey: string,
  change: Change.t<Internal.entity>,
}

type t = {
  // How many runs the batch had kept when this one started.
  startedAt: int,
  // A batch's first runs of its events are preload runs: context.isPreload
  // is true in them.
  isPreload: bool,
  // A preload run that read context.isPreload may have skipped work for it,
  // so the batch runs the event again rather than keep it.
  mutable readIsPreload: bool,
  // Every row it read by id, held or not: its table and key, side by side.
  mutable readTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable readKeys: Null.t<array<string>>,
  // Every table it filtered with getWhere.
  mutable filteredTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable writes: Null.t<array<write>>,
  // What else it holds until kept, in order: deliveries, log lines, recorded
  // effect calls.
  mutable onKeep: Null.t<array<unit => unit>>,
  rows: rows,
  // Set aside for a run again: nothing it does from then on counts.
  mutable isAbandoned: bool,
  mutable isKept: bool,
}

let make = (~startedAt, ~isPreload, ~rows): t => {
  startedAt,
  isPreload,
  readIsPreload: false,
  rows,
  readTables: Null.null,
  readKeys: Null.null,
  filteredTables: Null.null,
  writes: Null.null,
  onKeep: Null.null,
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

let read = (attempt: t, ~table, ~entityKey) => {
  attempt.readTables = attempt.readTables->push(table)
  attempt.readKeys = attempt.readKeys->push(entityKey)
}

let filtered = (attempt: t, ~table) => attempt.filteredTables = attempt.filteredTables->push(table)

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

// What context.isPreload reads in the run.
let readIsPreload = (attempt: t) => {
  if attempt.isPreload {
    attempt.readIsPreload = true
  }
  attempt.isPreload
}

// The batch can keep the run: it didn't branch on being a preload run, and
// no run kept since it started wrote what it read.
let isValid = (attempt: t) => {
  let startedAt = attempt.startedAt
  let isValid = ref(!attempt.readIsPreload)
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

// Keeps the run as the `position`-th of its batch.
let keep = (attempt: t, ~position) => {
  attempt.isKept = true
  attempt.writes->forEach(({table, entityKey, change}) => {
    table->InMemoryTable.Entity.set(change)
    table.keptAt->Utils.Map.set(entityKey, position)->ignore
    table.tableKeptAt = position
  })
  attempt.onKeep->forEach(apply => apply())
  attempt.onKeep = Null.null
}
