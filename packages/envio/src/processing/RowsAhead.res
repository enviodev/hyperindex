// The rows the runs ahead of the front work with: what they changed themselves,
// and what they have read into Rust's memory, for the front to find there. None
// of it ever reaches a run at the front.

// A change of a run ahead, with its event's position.
type change = {position: float, entity: option<Internal.entity>}

type read = {
  // Settled once its rows are there, with whether storage answered. Never rejects.
  landed: promise<bool>,
  resolve: bool => unit,
}

// Rows of an entity within one chain scope.
type table = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  // By row key.
  changes: Map.t<string, change>,
  // The ids asked for since they were last sent, for events from `first` to
  // `last`. `read` when some run waits for them.
  mutable wanted: array<string>,
  mutable first: float,
  mutable last: float,
  mutable read: option<read>,
  // The furthest event each row was asked for, by row key, for no row to be asked
  // for again before the front got there. Those asked for longest ago are let go.
  mutable askedFor: Map.t<string, float>,
  mutable askedForBefore: Map.t<string, float>,
  // A read by id in this scope, naming none.
  conditions: array<LoadCondition.t>,
}

type t = {
  hostState: HostState.t,
  tables: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  // Those with ids to send.
  mutable asked: array<table>,
  mutable isSendAsked: bool,
  // There was no event left to run ahead.
  mutable isIdle: bool,
  // The position of the event at the front.
  mutable front: float,
  // Counts the event loop's turns the runs ahead were started or gone on with in.
  mutable turn: int,
}

let make = (~hostState): t => {
  hostState,
  tables: Map.make(),
  asked: [],
  isSendAsked: false,
  isIdle: false,
  front: 0.,
  turn: 0,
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
      changes: Map.make(),
      wanted: [],
      first: 0.,
      last: 0.,
      read: None,
      askedFor: Map.make(),
      askedForBefore: Map.make(),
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

let change = (table: table, ~entityKey, ~position, entity) =>
  switch table.changes->Map.get(entityKey) {
  | Some({position: latest}) if latest > position => ()
  | _ => table.changes->Map.set(entityKey, {position, entity})
  }

// What an event before the one at `position` changed the row to.
let changed = (table: table, ~entityKey, ~position) =>
  if table.changes->Map.size === 0 {
    None
  } else {
    switch table.changes->Map.get(entityKey) {
    | Some(change) if change.position < position => Some(change)
    | _ => None
    }
  }

// The front passed the event that made the change, or it is not to run.
let forgetChange = (table: table, ~entityKey, ~position) =>
  switch table.changes->Map.get(entityKey) {
  | Some({position: latest}) if latest === position => table.changes->Map.delete(entityKey)->ignore
  | _ => ()
  }

// Hands over what runs ahead asked for, and where the front is. Whether memory
// has room for more. `isIdle`: there is no event left to run ahead for now.
let handOver = (rows: t, ~isIdle) => {
  rows.isIdle = isIdle
  let {hostState, front, asked} = rows
  rows.asked = []
  if hostState->HostState.isStopped {
    asked->Array.forEach(({read}) => read->Option.forEach(({resolve}) => resolve(false)))
    false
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
        ids: wanted,
      }
    })
    hostState->HostState.runtime->Runtime.lookAhead(~front, ~isIdle, wanted)
  }
}

let maxRowsAskedFor = 16_384

let isPastFront = (asked, ~front) =>
  switch asked {
  | Some(position) => position > front
  | None => false
  }

let ask = (rows: t, table: table, ~position, entityId) => {
  if table.wanted->Array.length === 0 {
    rows.asked->Array.push(table)->ignore
    table.first = position
    table.last = position
  } else if position < table.first {
    table.first = position
  } else if position > table.last {
    table.last = position
  }
  table.wanted
  ->Array.push(entityId->LoadFilter.idTextOrThrow(~table=table.entityConfig.table))
  ->ignore
}

// Has the row read into Rust's memory, where it stays until the front passed the
// event at `position`: the one there finds it, and what it leaves of it stays at
// hand. The caller hands over what it has runs ask for at once.
let want = (rows: t, table: table, ~position, ~entityKey, entityId) => {
  let {front} = rows
  if (
    !(table.askedFor->Map.get(entityKey)->isPastFront(~front)) &&
    !(table.askedForBefore->Map.get(entityKey)->isPastFront(~front))
  ) {
    if table.askedFor->Map.size >= maxRowsAskedFor {
      table.askedForBefore = table.askedFor
      table.askedFor = Map.make()
    }
    table.askedFor->Map.set(entityKey, position)
    rows->ask(table, ~position, entityId)
  }
}

// The same for a run that waits for the row: settled once the read is over, with
// whether storage answered. The row may still be unknown then: Rust keeps no row
// a batch may have changed meanwhile.
let bring = (rows: t, table: table, ~position, entityId) => {
  rows->ask(table, ~position, entityId)
  if !rows.isSendAsked {
    rows.isSendAsked = true
    NodeJs.setImmediate(() => {
      rows.isSendAsked = false
      if rows.asked->Utils.Array.notEmpty {
        rows->handOver(~isIdle=rows.isIdle)->ignore
      }
    })
  }
  switch table.read {
  | Some({landed}) => landed
  | None =>
    let resolveRef = ref(_ => ())
    let landed = Promise.make((resolve, _) => resolveRef := resolve)
    table.read = Some({landed, resolve: resolveRef.contents})
    landed
  }
}
