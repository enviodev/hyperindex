// The rows and filters at hand. A row is there as the latest run left it, or as Rust told it.

open HandlerRun
open RunState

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

// A hand-over joins its names by NUL characters, so one within a name is written another way. Rust
// undoes it with `unescaped`.
let escapeNul: string => string = %raw(`(name) =>
  /[\\\0]/.test(name) ? name.replaceAll("\\", "\\\\").replaceAll("\0", "\\0") : name`)

// The cell of the filter. Throws if storage can't be read by it.
let filterOf = (loop: t, table: table, parsed: EntityFilter.t) => {
  let {entityConfig, scope} = table
  let key = parsed->EntityFilter.toString(~table=entityConfig.table)->escapeNul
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
        scope->Internal.scopeSuffix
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

// Puts the row at hand, and updates which known filters match it.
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

// The same for a run of the event at `position`. A later event may have run before and left a newer
// version, which this one replaces.
let putRowOf = (loop: t, cell: cell, row, ~position, ~leftAt) => {
  if cell.isAtHand && cell.leftAt > position {
    loop.lastHandOverThatHoldsBackNewEvents = loop.handOvers
  }
  cell->putRow(row, ~leftAt)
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

// Notes that the row was put at hand. Rust hears of that later, so what it tells of a filter until
// then may lack the row.
let noteRowPutAtHand = (loop: t, cell: cell) =>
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

let noteRowLetGoOf = (loop: t) => loop.leftSince->Array.forEach(left => left.isAnyLost = true)

// Lets go of a row that is wrong. The matches of filters aren't known any more, because the right
// row may match others.
let letGoOf = (loop: t, cell: cell) => {
  cell.isAtHand = false
  cell.table->forgetFilters
  loop->noteRowLetGoOf
}

// Has the matches of the filter known from now on. No row outside `mayMatch` matches it. Nothing is
// learned if one of those isn't at hand any more.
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

// Lets go of all rows at hand, and of all numbers. Runs that are under way keep the cells they
// wrote, were told of or wait for, but those have to be named anew as well.
let forgetRows = (loop: t) => {
  let release = (named: named) => named.keptFrom = named.namedCells->Array.length
  loop.unnumbered->Array.forEach(release)
  release(loop.named)
  loop.cellsByNumber = Map.make()
  loop.rowsPreloadsLeft->Map.clear
  loop->noteRowLetGoOf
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
    | Some({status: Running, writes, asked} as run) =>
      [writes->Null.toOption, run->ownRows]->Array.forEach(rows =>
        rows->Option.forEach(rows => rows->Map.forEachWithKey((_, cell) => keep(cell)))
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
      // High enough to ask Rust at first. See `RowReads.find`.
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
