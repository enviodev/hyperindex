// What the runs Rust plans go on with: the events, the rows and filters at hand, and what Rust
// is yet to hear.

open PlannedRun

// The rows of one entity that the runs since the last hand-over left, as they are staged.
type writtenRows = {
  writtenEntity: Internal.entityConfig,
  writers: array<StagedRows.writer>,
  mutable writtenCells: array<cell>,
  mutable left: array<row>,
}

type chunk = {
  // Those that come later have higher ones, whatever their chain.
  chunkNumber: int,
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
type named = {namedCells: array<cell>, mutable keptFrom: int}

// Events run in order that Rust hasn't heard of, from the one at `from` on, and the rows they
// left.
type stretch = {
  mutable from: float,
  mutable changed: array<cell>,
  // The outputs those used Rust is to have stored, each with the first event that did.
  used: Map.t<call, float>,
}

type effectCalls = {effectNumber: int, mutable byKey: Map.t<string, call>}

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
  // For handlers that read `context.isPreload`: the first event that may need a preload run,
  // the last hand-over that let go of rows, and the event before which all have to be stored
  // for the rows Rust has in memory to be the right ones since.
  mutable nextPreload: float,
  mutable forgottenIn: int,
  // How many hand-overs Rust had taken as it told last.
  mutable heardOf: int,
  mutable forgottenUntil: float,
  // What preload runs left of rows, for those of the events after them, each with the last
  // event that did.
  expectedRows: Map.t<cell, (row, float)>,
  // Some run read `context.isPreload`, which no source told. Every event starts over.
  mutable foundIsPreload: bool,
  handlers: Map.t<unknown, handlerUse>,
  // One in so many of them.
  mutable eventsPerProbe: float,
  mutable stretch: Null.t<stretch>,
  // What the run in order that goes on read, in case it won't count.
  reads: array<cell>,
  // The last hand-over that tells of anything but events run to their end one after another.
  mutable irregularIn: int,
  // Some store keeps what every block left.
  mutable keepsBlocks: bool,
  // Once a run left a row no store takes, each tells of what it wrote whether they do: the one
  // that did is to fail.
  mutable checksRows: bool,
  // Runs read by filters, so what they leave is noted until Rust knows: with the hand-over that
  // tells of it.
  mutable usesFilters: bool,
  mutable leftSince: array<KnownFilters.left>,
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
  // By the operation that names them in metrics.
  filterKinds: Map.t<string, int>,
  mutable addedKinds: array<Runtime.filterKind>,
  // --- Calls of effects. ---
  callsOf: Map.t<EffectState.effectCacheInMemTable, effectCalls>,
  // As Rust numbers them.
  effects: array<EffectState.effectCacheInMemTable>,
  mutable callsByNumber: Map.t<int, call>,
  mutable nextCall: int,
  mutable addedEffects: array<Runtime.effectToCall>,
  // The effect of each of the last calls, up to `nextCall`.
  mutable addedCalls: array<int>,
  // See `HandedOver` in Rust.
  mutable awaitedOutputs: array<int>,
  mutable callsOver: array<int>,
  mutable isWakeAsked: bool,
  mutable outputsLetGoOf: array<int>,
  // What Rust is yet to number, by hand-over.
  mutable unnumbered: array<named>,
  // --- The run that goes on now, until no microtask is left that could be its. ---
  mutable current: Null.t<run>,
  mutable isTickAsked: bool,
  // Nothing to do until something comes.
  mutable isIdle: bool,
  // Not for Rust to plan, but for storage, an effect or something of its handler's own.
  mutable isFrontWaiting: bool,
  mutable turnedAt: Clock.timeRef,
  // How long the running batch had nothing to do but wait.
  mutable idleSince: Clock.timeRef,
  mutable secondsWaited: float,
  mutable stuckTimer: Null.t<Clock.timer>,
  // Those that await answers.
  mutable awaiting: array<run>,
  // What everything asked for in vain in this turn of the event loop gets.
  mutable abort: Null.t<abort>,
}

@set external setLength: (array<'a>, int) => unit = "length"

let clock = (loop: t) => loop.runtime.params.hostState->HostState.clock

// Of handlers that read `context.isPreload`, runs early are for what they find out alone. The
// one that counts comes at the event's turn, one after another, and is never aborted.
let readsIsPreload = (loop: t) => loop.runtime.params.readsIsPreload

let eventAt = (loop: t, position) => loop.events->Array.get((position -. loop.front)->Float.toInt)

// Those come first in a batch.
let isAfterRollback = ({events}: t) =>
  switch events->Array.get(0) {
  | Some({subject: Rollback(_)}) => true
  | Some({subject: Item(_)}) | None => false
  }

// The first event no run that counts is over for. More than one goes on for `onRollback` alone.
let ranUntil = ({nextFresh, front} as loop: t) => {
  let until = ref(loop->isAfterRollback ? front : Math.max(front, nextFresh -. 1.))
  while (
    until.contents < nextFresh &&
      switch loop->eventAt(until.contents)->Option.flatMap(({run}) => run->Null.toOption) {
      | Some({status: Running | Failed(_)}) => false
      | _ => true
      }
  ) {
    until := until.contents +. 1.
  }
  until.contents
}

// Handlers of `onRollback` are over before any other starts. They only read, so those of
// other chains don't wait for each other.
let waitsForRollback = (loop: t, position) =>
  loop->isAfterRollback && {
      let chainId = switch loop->eventAt(position) {
      | Some({subject: Rollback({chainId})}) => Some(chainId)
      | Some({subject: Item(_)}) | None => None
      }
      loop.events->Array.some(event =>
        switch event {
        | {subject: Rollback({chainId: of_}), run} =>
          event.position < position &&
          (chainId === None || chainId === Some(of_)) &&
          switch run->Null.toOption {
          | Some({status: Over | Stored, isPreload: false}) => false
          | _ => true
          }
        | {subject: Item(_)} => false
        }
      )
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
      filter: Null.null,
    }
    table.cells->Map.set(key, cell)
    cell
  }
}

// The filter's cell. Throws where the filter can't be asked storage.
let filterOf = (loop: t, table: table, parsed: EntityFilter.t) => {
  let {entityConfig, scope} = table
  // A value may have the NUL that stands between two ids where Rust is told of them.
  let key =
    parsed
    ->EntityFilter.toString(~table=entityConfig.table)
    ->String.replaceAll("\\", "\\\\")
    ->String.replaceAll("\x00", "\\0")
  switch table.filters->Map.get(key) {
  | Some(cell) => cell
  | None =>
    loop.usesFilters = true
    let conditions = LoadFilter.make(
      ~filter=parsed->EntityFilter.scoped(~table=entityConfig.table, ~scope),
      ~table=entityConfig.table,
      ~column=field => field.pgDbFieldName,
    )
    let operation =
      parsed->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++
        scope->InMemoryStore.scopeSuffix
    let kind = switch loop.filterKinds->Map.get(operation) {
    | Some(kind) => kind
    | None =>
      let kind = loop.filterKinds->Map.size
      loop.filterKinds->Map.set(operation, kind)
      loop.addedKinds
      ->Array.push({
        operation,
        conditions: conditions->Array.map(condition => {...condition, values: []}),
      })
      ->ignore
      kind
    }
    let cell = {
      table,
      key,
      id: key->EntityId.unsafeOfString,
      number: None,
      namedIn: -1,
      namedAt: 0,
      isAtHand: false,
      row: Null.null,
      leftAt: 0.,
      filter: {
        parsed,
        matches: parsed->EntityFilter.makeMatcher(~table=entityConfig.table),
        conditions,
        kind,
        matching: Set.make(),
        isKnown: false,
        toldTo: 0.,
      }->Null.make,
    }
    table.filters->Map.set(key, cell)
    cell
  }
}

// Puts the row at hand, and with it whether each known filter matches it.
let putRow = (cell: cell, row, ~leftAt) => {
  switch cell.table.knownFilters->Null.toOption {
  | Some(known) =>
    known->KnownFilters.update(cell, ~before=cell.isAtHand ? cell.row : Null.null, row)
  | None => ()
  }
  cell.isAtHand = true
  cell.row = row
  cell.leftAt = leftAt
}

let forgetFilters = (table: table) =>
  if table.knownFilters !== Null.null {
    table.knownFilters = Null.null
    table.filters->Map.forEach(({filter}) =>
      filter
      ->Null.toOption
      ->Option.forEach(filter => {
        filter.isKnown = false
        filter.matching = Set.make()
      })
    )
  }

// Notes a row put at hand that a filter may match Rust tells of without knowing the row.
let noteLeft = (loop: t, cell: cell) =>
  if loop.usesFilters {
    let left = switch loop.leftSince->Array.last {
    | Some({leftIn} as left) if leftIn === loop.handOvers => left
    | _ =>
      let left: KnownFilters.left = {
        leftIn: loop.handOvers,
        cells: [],
        indexes: [],
        isAnyLost: false,
      }
      loop.leftSince->Array.push(left)->ignore
      left
    }
    left.cells->Array.push(cell)->ignore
  }

let noteLost = (loop: t) => loop.leftSince->Array.forEach(left => left.isAnyLost = true)

// Which filters match the right row nobody here can tell.
let letGoOf = (loop: t, cell: cell) => {
  cell.isAtHand = false
  cell.table->forgetFilters
  loop->noteLost
}

// Keeps which rows match from now on, told as of some event, where every row at hand that may
// since is among `mayMatch`.
let learnFilter = (cell: cell, {matches} as filter: filter, ~mayMatch: array<cell>) =>
  if !filter.isKnown && mayMatch->Array.every(({isAtHand}) => isAtHand) {
    filter.isKnown = true
    filter.matching = Set.make()
    mayMatch->Array.forEach(cell =>
      switch cell.row->Null.toOption {
      | Some(entity) if matches(entity) => filter.matching->Set.add(cell)
      | _ => ()
      }
    )
    let {table} = cell
    let known = switch table.knownFilters->Null.toOption {
    | Some(known) => known
    | None =>
      let known = {byField: [], others: []}
      table.knownFilters = known->Null.make
      known
    }
    known->KnownFilters.add(cell, filter)
  }

// Lets go of every row at hand and its number. Runs that go on by themselves still know those
// they wrote, were told of or wait for.
let forgetRows = (loop: t) => {
  let release = (named: named) => named.keptFrom = named.namedCells->Array.length
  loop.unnumbered->Array.forEach(release)
  release(loop.named)
  loop.cellsByNumber = Map.make()
  loop.expectedRows->Map.clear
  loop->noteLost
  loop.tables->Array.forEach(table => {
    table.cells = Map.make()
    table->forgetFilters
    table.filters = Map.make()
  })
  let keep = (cell: cell) => {
    let {table} = cell
    (cell.filter === Null.null ? table.cells : table.filters)->Map.set(cell.key, cell)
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
      asked->Array.forEach(({askedFor}) =>
        switch askedFor {
        | Cell(cell) => keep(cell)
        | OutputOf(_) => ()
        }
      )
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
      filters: Map.make(),
      knownFilters: Null.null,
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
