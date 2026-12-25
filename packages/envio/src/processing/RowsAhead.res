// The rows runs work with, each in one cell from the first time some run asks for it
// until there are too many: what it is at the front, what runs ahead of it changed it to
// and for whom it was asked for. The front never sees what runs ahead changed.

type cell = {
  // The row as the event at the front finds it, null when there is none. None as long
  // as only Rust or storage knows. Every run that is kept writes its changes here, so
  // what is here is the newest.
  mutable row: option<Null.t<Internal.entity>>,
  // The furthest event it was asked for, -1 when none.
  mutable askedUntil: float,
  // The furthest event whose run ahead changed it, -1 when none, and what to.
  mutable changedAt: float,
  mutable changed: option<Internal.entity>,
}

type read = {
  // Settled once its rows are there. Never rejects.
  landed: promise<HostState.bringing>,
  resolve: HostState.bringing => unit,
}

// Rows of an entity within one chain scope.
type table = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  // By row key. Those nothing asked for in a while are let go: the ones left behind in
  // `cellsBefore` when `cells` is.
  mutable cells: Map.t<string, cell>,
  mutable cellsBefore: Map.t<string, cell>,
  // The ids asked for since they were last sent, for events from `first` to
  // `last`. `read` when some run waits for them.
  mutable wanted: array<string>,
  mutable first: float,
  mutable last: float,
  mutable read: option<read>,
  // A read by id in this scope, naming none.
  conditions: array<LoadCondition.t>,
}

type t = {
  hostState: HostState.t,
  tables: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  // The loaders of the batches to come: their tables take what runs that are kept
  // change.
  mutable loadersAhead: array<RowsLoader.t>,
  // Those with ids to send.
  mutable asked: array<table>,
  mutable isSendAsked: bool,
  // What runs ahead do next. As long as they don't go on, nothing more is sure to be
  // handed over, and Rust reads what they asked for so far at once.
  mutable runsAhead: unit => Runtime.runsAhead,
  // The position of the event at the front.
  mutable front: float,
  // Rows read as of an earlier batch than this may be older than what a cell that was let
  // go held.
  mutable leastBatch: float,
  // About how much memory the cells take that were made or filled since some were let
  // go last.
  mutable bytes: float,
  maxBytes: float,
  // Moves on once all that ran by the time a run asked for something waits for the
  // answer: what it asks for after that is another go (RunDepth).
  mutable tick: int,
  mutable isTickAsked: bool,
}

let make = (~hostState): t => {
  hostState,
  tables: Map.make(),
  loadersAhead: [],
  asked: [],
  isSendAsked: false,
  runsAhead: () => AreOver,
  front: 0.,
  leastBatch: 0.,
  bytes: 0.,
  // 16 MB unless told otherwise.
  maxBytes: hostState->HostState.inMemoryObjectsTarget *. 160.,
  tick: 0,
  isTickAsked: false,
}

// One microtask for all the runs that go on in one go of the event loop.
let askTick = (rows: t) =>
  if !rows.isTickAsked {
    rows.isTickAsked = true
    RowsLoader.onNextMicrotask(() => {
      rows.isTickAsked = false
      rows.tick = rows.tick + 1
    })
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
      read: None,
      conditions: LoadFilter.make(
        ~filter=EntityFilter.byIds([])->EntityFilter.scoped(~table=entityConfig.table, ~scope),
        ~table=entityConfig.table,
        ~column=field => field.pgDbFieldName,
      ),
    }
    byScope->Map.set(scope, table)
    table
  }
}

// Of a cell, beside its row.
let bytesPerCell = 200.

let findCell = (table: table, entityKey) =>
  switch table.cells->Map.get(entityKey) {
  | Some(_) as found => found
  | None if table.cellsBefore->Map.size > 0 =>
    let found = table.cellsBefore->Map.get(entityKey)
    switch found {
    | Some(cell) => table.cells->Map.set(entityKey, cell)
    | None => ()
    }
    found
  | None => None
  }

let cellOf = (rows: t, table: table, entityKey) =>
  switch table->findCell(entityKey) {
  | Some(cell) => cell
  | None =>
    let cell = {row: None, askedUntil: -1., changedAt: -1., changed: None}
    table.cells->Map.set(entityKey, cell)
    rows.bytes = rows.bytes +. bytesPerCell
    cell
  }

let toRow = (entity: option<Internal.entity>) =>
  switch entity {
  | Some(entity) => entity->Null.make
  | None => Null.null
  }

let forEachTable = (rows: t, f) => rows.tables->Map.forEach(byScope => byScope->Map.forEach(f))

// `lastBatch` changed rows, which take `changedBytes`.
let afterBatch = (rows: t, ~lastBatch, ~changedBytes) => {
  rows.bytes = rows.bytes +. changedBytes
  if rows.bytes > rows.maxBytes {
    rows.bytes = 0.
    rows.leastBatch = lastBatch
    rows->forEachTable(table => {
      table.cellsBefore = table.cells
      table.cells = Map.make()
    })
  }
}

// A rollback changed rows. Nothing read before it is of any use, and as long as it isn't
// over, nothing read is.
let startRollback = (rows: t) => {
  rows.bytes = 0.
  rows.leastBatch = infinity
  rows->forEachTable(table => {
    table.cells = Map.make()
    table.cellsBefore = Map.make()
  })
}

let afterRollback = (rows: t, ~lastBatch) => rows.leastBatch = lastBatch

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
    let fill = (entityKey, row) =>
      switch table->findCell(entityKey) {
      | Some({row: None} as cell) => cell.row = Some(row)
      | Some(_) | None => ()
      }
    let outdated = Set.fromArray(outdated)
    entities->Array.forEachWithIndex((entity, place) =>
      if !(outdated->Set.has(place)) {
        fill(entity.id->EntityId.unsafeOfString->entityIdToKey, entity->Null.make)
      }
    )

    // An id of bytes has another key than its text.
    if entityIdToKey !== Table.bytesEntityIdToKey {
      missing->Array.forEach(id => fill(id, Null.null))
    }
  }
}

let change = (rows: t, table: table, ~entityKey, ~position, entity) => {
  let cell = rows->cellOf(table, entityKey)
  if position >= cell.changedAt {
    cell.changedAt = position
    cell.changed = entity
  }
}

// The front passed the event that made the change, or it is not to run.
let forgetChange = (table: table, ~entityKey, ~position) =>
  switch table->findCell(entityKey) {
  | Some({changedAt} as cell) if changedAt === position =>
    cell.changedAt = -1.
    cell.changed = None
  | _ => ()
  }

// Hands over what runs ahead asked for, and where the front is.
let handOver = (rows: t) => {
  let runsAhead = rows.runsAhead()
  let {hostState, front, asked} = rows
  rows.asked = []
  if hostState->HostState.isStopped {
    asked->Array.forEach(({read}) => read->Option.forEach(({resolve}) => resolve(Refused)))
  } else {
    let wanted = asked->Array.map((
      {entityConfig, scope, wanted, first, last, read, conditions} as table,
    ): Runtime.wantedRows => {
      table.wanted = []
      table.read = None
      {
        read: ?(read->Option.map(({resolve}) => hostState->HostState.nextBringing(resolve))),
        position: first,
        wantedUntil: last,
        entity: entityConfig.index,
        chainId: ?(scope->Internal.chainScopeChainId),
        conditions,
        ids: wanted->Array.join("\x00"),
      }
    })
    hostState->HostState.runtime->Runtime.lookAhead(~front, ~runsAhead, wanted)
  }
}

// Whether some table has `ids` ids to hand over, or some run waits for a row.
let isWorthHandingOver = (rows: t, ~ids) =>
  rows.asked->Array.some(({wanted, read}) => wanted->Array.length >= ids || read !== None)

let ask = (rows: t, table: table, ~position, cell, entityId) => {
  // Throws for an id storage has no such rows by, so before anything changes.
  let id = entityId->LoadFilter.idTextOrThrow(~table=table.entityConfig.table)
  cell.askedUntil = position
  if table.wanted->Array.length === 0 {
    rows.asked->Array.push(table)->ignore
    table.first = position
    table.last = position
  } else if position < table.first {
    table.first = position
  } else if position > table.last {
    table.last = position
  }
  table.wanted->Array.push(id)->ignore
}

// Has the row read into Rust's memory, where it stays until the front passed the
// event at `position`: the one there finds it, and what it leaves of it stays at
// hand. The caller hands over what it has runs ask for at once.
let want = (rows: t, table: table, ~position, ~entityKey, entityId) => {
  let cell = rows->cellOf(table, entityKey)
  if cell.askedUntil <= rows.front {
    rows->ask(table, ~position, cell, entityId)
  }
}

// What a run asks for once the slice it started in is over is handed over on the
// event loop's next turn.
let askSend = (rows: t) =>
  if !rows.isSendAsked {
    rows.isSendAsked = true
    NodeJs.setImmediate(() => {
      rows.isSendAsked = false
      if rows.asked->Utils.Array.notEmpty {
        rows->handOver
      }
    })
  }

// The same for a run that waits for the row: settled once the read is over, with
// whether storage answered. The row may still be unknown then: Rust keeps no row
// a batch may have changed meanwhile.
let bring = (rows: t, table: table, ~position, ~entityKey, entityId) => {
  rows->ask(table, ~position, rows->cellOf(table, entityKey), entityId)
  rows->askSend
  switch table.read {
  | Some({landed}) => landed
  | None =>
    let resolveRef = ref(_ => ())
    let landed = Promise.make((resolve, _) => resolveRef := resolve)
    table.read = Some({landed, resolve: resolveRef.contents})
    landed
  }
}
