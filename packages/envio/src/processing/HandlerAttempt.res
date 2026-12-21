// One run of a handler against the rows its batch holds. A run reads only
// those rows: one it doesn't hold stops it, and the batch asks Rust for the
// rows the stopped runs missed. What a run would change (entity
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

type write = {
  table: InMemoryTable.Entity.t,
  entityKey: string,
  change: Change.t<Internal.entity>,
}

type t = {
  // How many runs the batch had kept when this one started.
  startedAt: int,
  // Every row it read by id, held or not: its table and key, side by side.
  mutable readTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable readKeys: Null.t<array<string>>,
  // Every table it filtered with getWhere.
  mutable filteredTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable writes: Null.t<array<write>>,
  // What else it holds until kept, in order: deliveries, log lines, recorded
  // effect calls.
  mutable onKeep: Null.t<array<unit => unit>>,
  mutable misses: Null.t<array<miss>>,
  // Set by the batch running it: ends the run's turn.
  mutable stop: unit => unit,
  // Stopped on a miss, or set aside: nothing it does from then on counts.
  mutable isAbandoned: bool,
  mutable isKept: bool,
}

let make = (~startedAt): t => {
  startedAt,
  misses: Null.null,
  stop: () => (),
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

let misses = (attempt: t) => attempt.misses->Null.getOr([])

// A read the batch can't answer: the run stops at it and never resumes. A new
// promise for every read, so a stopped run is garbage once nothing else holds
// it: one shared promise would keep every stopped run waiting on it alive.
let never = (): promise<'a> => Promise.make((_, _) => ())

let miss = (attempt: t, miss) => {
  attempt.misses = attempt.misses->push(miss)
  attempt.stop()
  never()
}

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

// No run kept since this one started wrote what it read.
let isValid = (attempt: t) => {
  let startedAt = attempt.startedAt
  let isValid = ref(true)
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
