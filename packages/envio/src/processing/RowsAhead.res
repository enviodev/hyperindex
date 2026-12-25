// The rows the runs ahead of the front work with: what they changed themselves,
// and what they have read into Rust's memory, for the front to find there. None
// of it ever reaches a run at the front.

// A change of a run ahead, with its event's position.
type change = {position: float, entity: option<Internal.entity>}

type read = {
  // Settled once its rows are there. Never rejects.
  landed: promise<HostState.bringing>,
  resolve: HostState.bringing => unit,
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
  // Rows of events ahead by key, null for one there is none of, for the front to have
  // at hand. They are the newest: each goes once the front takes it over or a run
  // that is kept changes it. Those brought longest ago go first.
  mutable brought: Map.t<string, Null.t<Internal.entity>>,
  mutable broughtBefore: Map.t<string, Null.t<Internal.entity>>,
  mutable broughtBytes: float,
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
  // The last batch or rollback Rust knows to have changed rows.
  mutable lastBatch: float,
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
  lastBatch: 0.,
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
      changes: Map.make(),
      wanted: [],
      first: 0.,
      last: 0.,
      read: None,
      askedFor: Map.make(),
      askedForBefore: Map.make(),
      brought: Map.make(),
      broughtBefore: Map.make(),
      broughtBytes: 0.,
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

let maxRowsBrought = 32_768
let maxBytesBrought = 16_000_000.

let receive = (
  rows: t,
  table: table,
  {batch, rows: result, bytes, outdated, missing}: Runtime.newestRows,
) => {
  let {hostState} = rows
  let {entityConfig, scope} = table
  // Read whether or not they are still the newest, which frees them in Rust.
  let entities =
    hostState
    ->HostState.runtime
    ->Storage.readRowsOrThrow(~entityConfig, ~conditions=table.conditions, result)
  if batch === rows.lastBatch && !(hostState->HostState.isStopped) {
    table.broughtBytes = table.broughtBytes +. bytes
    if table.brought->Map.size > maxRowsBrought || table.broughtBytes > maxBytesBrought {
      table.broughtBefore = table.brought
      table.brought = Map.make()
      table.broughtBytes = bytes
    }
    // What the running batch has of a row is newer.
    let ofBatch = hostState->InMemoryStore.findInMemTable(~entityConfig, ~scope)
    let {brought} = table
    let {entityIdToKey} = entityConfig.table
    let add = (entityKey, entity) =>
      switch ofBatch->Option.flatMap(ofBatch =>
        ofBatch->InMemoryTable.Entity.latestChange(entityKey)
      ) {
      | Some(_) => ()
      | None => brought->Map.set(entityKey, entity)
      }
    let outdated = Set.fromArray(outdated)
    entities->Array.forEachWithIndex((entity, place) =>
      if !(outdated->Set.has(place)) {
        add(entity.id->EntityId.unsafeOfString->entityIdToKey, entity->Null.make)
      }
    )

    // An id of bytes has another key than its text.
    if entityIdToKey !== Table.bytesEntityIdToKey {
      missing->Array.forEach(id => add(id, Null.null))
    }
  }
}

let findBrought = (table: table, entityKey) =>
  switch table.brought->Map.size > 0 ? table.brought->Map.get(entityKey) : None {
  | Some(_) as found => found
  | None => table.broughtBefore->Map.size > 0 ? table.broughtBefore->Map.get(entityKey) : None
  }

let forgetBrought = (table: table, entityKey) => {
  if table.brought->Map.size > 0 {
    table.brought->Map.delete(entityKey)->ignore
  }
  if table.broughtBefore->Map.size > 0 {
    table.broughtBefore->Map.delete(entityKey)->ignore
  }
}

// A rollback took back what they were read with.
let forgetAllBrought = (rows: t) =>
  rows.tables->Map.forEach(byScope =>
    byScope->Map.forEach(table => {
      table.brought = Map.make()
      table.broughtBefore = Map.make()
      table.broughtBytes = 0.
    })
  )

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

// Whether some run ahead asked for the row lately.
let wasAskedFor = (table: table, entityKey) =>
  table.askedFor->Map.has(entityKey) || table.askedForBefore->Map.has(entityKey)

// Whether some table has `ids` ids to hand over, or some run waits for a row.
let isWorthHandingOver = (rows: t, ~ids) =>
  rows.asked->Array.some(({wanted, read}) => wanted->Array.length >= ids || read !== None)

let maxRowsAskedFor = 16_384

let isPastFront = (asked, ~front) =>
  switch asked {
  | Some(position) => position > front
  | None => false
  }

let ask = (rows: t, table: table, ~position, ~entityKey, entityId) => {
  if table.askedFor->Map.size >= maxRowsAskedFor {
    table.askedForBefore = table.askedFor
    table.askedFor = Map.make()
  }
  table.askedFor->Map.set(entityKey, position)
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
    rows->ask(table, ~position, ~entityKey, entityId)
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
  rows->ask(table, ~position, ~entityKey, entityId)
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
