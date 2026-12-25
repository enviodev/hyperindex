// Brings the rows a batch's runs miss into its tables. A row a run at the front
// asks for by id is mostly in Rust's memory, written or read by an earlier batch
// or brought there for a run ahead, and is had at once. The rest are read from
// storage: every one the front missed in one go, or every filter the runs ahead
// missed until they have nothing left to do. What some read in flight brings is
// waited for, not read again.

// A row or the rows of a filter the batch doesn't hold.
type miss =
  | ById({table: InMemoryTable.Entity.t, entityId: EntityId.t})
  | ByFilter({table: InMemoryTable.Entity.t, filter: EntityFilter.t})

type read = {
  // Asked for by runs ahead: on rows an earlier event may be about to change, so
  // what storage refuses of it is no error.
  isAhead: bool,
  misses: array<miss>,
  // What it brings, as `inFlight` has it.
  keys: array<(InMemoryTable.Entity.t, string)>,
  // Settled once the rows are in the tables.
  landed: promise<unit>,
  resolve: unit => unit,
  reject: exn => unit,
}

// A loader fills the tables of one batch and no other's: a run that outlives its batch
// reads into tables nobody looks at any more. They are made before the batch runs, for
// the filters of its events to be read meanwhile.
type stage =
  // Its tables take the changes of the batches before its own, as they are made.
  | AheadOfBatch
  // Its tables are the running batch's.
  | BatchRuns
  | BatchIsOver

type rec t = {
  hostState: HostState.t,
  mutable stage: stage,
  // The one it joined: its batch has events of several chains.
  mutable joined: option<t>,
  tables: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, InMemoryTable.Entity.t>>,
  // By table, then by row key or `?` and filter key: the read bringing it.
  inFlight: Map.t<InMemoryTable.Entity.t, Map.t<string, read>>,
  // They take what runs miss until they are sent, those of the front apart: it
  // must not fail with another's.
  mutable nextFront: option<read>,
  mutable nextAhead: option<read>,
  // Those of the runs ahead that are under way.
  mutable aheadInFlight: int,
  // Called when runs ahead ask for the first of a read, and when one is over.
  mutable onAhead: unit => unit,
  // Called when a read of the front is over.
  mutable onFrontRead: unit => unit,
  // The latest read of the front, until it is over.
  mutable frontRead: option<read>,
  // The read of the front that failed, which ends the batch.
  mutable failure: option<exn>,
}

let make = (~hostState, ~stage): t => {
  hostState,
  stage,
  joined: None,
  tables: Map.make(),
  inFlight: Map.make(),
  nextFront: None,
  nextAhead: None,
  aheadInFlight: 0,
  onAhead: ignore,
  onFrontRead: ignore,
  frontRead: None,
  failure: None,
}

// Runs `f` once the microtasks queued by now have. Node's queueMicrotask does
// the same but makes an async resource per call, which every read would pay.
let resolved = Promise.resolve()
let onNextMicrotask = (f: unit => unit) => resolved->Promise.thenResolve(f)->ignore

let filterKeyOf = (filter, ~table: InMemoryTable.Entity.t) =>
  filter->EntityFilter.toString(~table=table.entityConfig.table)

let inFlightOf = (loader: t, ~table, ~key) =>
  switch loader.inFlight->Map.get(table) {
  | Some(reads) => reads->Map.get(key)
  | None => None
  }

// The read bringing every row a filter matches, while it is in flight: the
// filter's index is not complete before.
let filterInFlight = (loader: t, ~table, ~filterKey) =>
  loader->inFlightOf(~table, ~key="?" ++ filterKey)

// Puts the row into the table if Rust knows it, or that there is none.
let findRow = (loader: t, ~table: InMemoryTable.Entity.t, entityId) => {
  let {entityConfig, scope} = table
  switch loader.hostState->HostState.runtime->EntityRow.find(~entityConfig, ~scope, entityId) {
  | Unknown => false
  | Known(entity) =>
    table->InMemoryTable.Entity.initValue(~entityId, ~entity)
    true
  }
}

// What a storage read asks for: one read per table for the ids, and one per
// filter, filters of one shape on one field merged into one.
type action =
  | Ids({table: InMemoryTable.Entity.t, ids: array<EntityId.t>})
  | Filter({table: InMemoryTable.Entity.t, filter: EntityFilter.t})

let actionsOf = (misses: array<miss>) => {
  let ids: Map.t<InMemoryTable.Entity.t, array<EntityId.t>> = Map.make()
  let toFill = Set.make()
  let filters: Map.t<InMemoryTable.Entity.t, dict<array<EntityFilter.t>>> = Map.make()
  misses->Array.forEach(miss =>
    switch miss {
    | ById({table, entityId}) =>
      switch ids->Map.get(table) {
      | Some(group) => group->Array.push(entityId)->ignore
      | None => ids->Map.set(table, [entityId])
      }
    | ByFilter({table, filter}) =>
      if !(table->InMemoryTable.Entity.hasIndex)(filter->filterKeyOf(~table)) {
        // Every filter gets its index before the rows land, so each row is
        // matched against all of them, whichever merged query brought it.
        table->InMemoryTable.Entity.addEmptyIndex(~filter, ~table=table.entityConfig.table)
        toFill->Set.add(table)
        let byShape = switch filters->Map.get(table) {
        | Some(byShape) => byShape
        | None =>
          let byShape = Dict.make()
          filters->Map.set(table, byShape)
          byShape
        }
        let shape = filter->EntityFilter.toOperationKey(~entityName=table.entityConfig.name)
        switch byShape->Utils.Dict.dangerouslyGetNonOption(shape) {
        | Some(group) => group->Array.push(filter)->ignore
        | None => byShape->Dict.set(shape, [filter])
        }
      }
    }
  )
  toFill->Set.forEach(InMemoryTable.Entity.fillIndexes)
  let actions = []
  ids->Map.forEachWithKey((ids, table) => actions->Array.push(Ids({table, ids}))->ignore)
  filters->Map.forEachWithKey((byShape, table) =>
    byShape->Utils.Dict.forEach(filters =>
      filters
      ->EntityFilter.merge
      ->Array.forEach(filter => actions->Array.push(Filter({table, filter}))->ignore)
    )
  )
  actions
}

// Reads the misses from storage into the tables they are of.
let load = async (loader: t, misses) => {
  let {hostState} = loader
  let storage = hostState->HostState.storage
  let reads =
    misses
    ->actionsOf
    ->Array.map(action => {
      let (table, filter, operation, whereSize) = switch action {
      | Ids({table, ids}) => (
          table,
          EntityFilter.byIds(ids->(Utils.magic: array<EntityId.t> => array<string>)),
          table.entityConfig->InMemoryStore.getByIdOperation(~scope=table.scope),
          ids->Array.length,
        )
      | Filter({table, filter}) => (
          table,
          filter,
          filter->EntityFilter.toOperationKey(~entityName=table.entityConfig.name) ++
            table.scope->InMemoryStore.scopeSuffix,
          filter->EntityFilter.valuesCount,
        )
      }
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
      let storage = storage.entityStoreName(entityConfig)
      (
        read,
        (result, time) => {
          let rows =
            hostState
            ->HostState.runtime
            ->Storage.readRowsOrThrow(~entityConfig, ~conditions=read.conditions, result)
          rows->Array.forEach(entity =>
            table->InMemoryTable.Entity.initValue(
              ~entityId=entity.id->EntityId.unsafeOfString,
              ~entity=Some(entity),
            )
          )
          switch action {
          | Ids({ids}) =>
            ids->Array.forEach(entityId =>
              table->InMemoryTable.Entity.initValue(~entityId, ~entity=None)
            )
          // Every row this filter's values could match is now in the table, so
          // a later getWhere naming any of them needs no read of its own.
          | Filter(_) =>
            table->InMemoryTable.Entity.recordLoadedValues(~filter, ~table=entityConfig.table)
          }
          hostState->HostState.recordStorageRead(
            ~storage,
            ~operation,
            ~time,
            ~whereSize,
            ~size=rows->Array.length,
          )
        },
      )
    })
  if reads->Utils.Array.notEmpty {
    let (results, times) = await hostState->HostState.readRows(
      reads->Array.map(((read, _)) => read),
    )
    reads->Array.forEachWithIndex(((_, land), index) =>
      land(results->Array.getUnsafe(index), times->Array.getUnsafe(index))
    )
  }
}

let makeRead = (~isAhead): read => {
  let resolveRef = ref(() => ())
  let rejectRef = ref(_ => ())
  let landed = Promise.make((resolve, reject) => {
    resolveRef := resolve
    rejectRef := reject
  })
  // Handled by whatever waits on it, which may be nothing by then.
  landed->Promise.catch(_ => Promise.resolve())->ignore
  {
    isAhead,
    misses: [],
    keys: [],
    landed,
    resolve: resolveRef.contents,
    reject: rejectRef.contents,
  }
}

// The read is over: what it was to bring is in the tables, or can be asked for
// again.
let endRead = (loader: t, read: read) => {
  if loader.frontRead === Some(read) {
    loader.frontRead = None
  }
  read.keys->Array.forEach(((table, key)) =>
    switch loader.inFlight->Map.get(table) {
    | Some(reads) => reads->Map.delete(key)->ignore
    | None => ()
    }
  )
}

let fail = (loader: t, read: read, exn) => {
  if !read.isAhead {
    loader.failure = Some(exn)
  }
  loader->endRead(read)
  read.misses->Array.forEach(miss =>
    switch miss {
    | ById(_) => ()
    | ByFilter({table, filter}) =>
      table->InMemoryTable.Entity.dropIndex(~filterKey=filter->filterKeyOf(~table))
    }
  )
  read.reject(exn)
}

let send = async (loader: t, read: read) =>
  switch await loader->load(read.misses) {
  | () =>
    loader->endRead(read)
    read.resolve()
    if !read.isAhead {
      loader.onFrontRead()
    }
  | exception exn => loader->fail(read, exn)
  }

// Sends what runs ahead missed so far.
let sendAhead = (loader: t) =>
  switch loader.nextAhead {
  | Some(read) =>
    loader.nextAhead = None
    loader.aheadInFlight = loader.aheadInFlight + 1
    loader
    ->send(read)
    ->Promise.thenResolve(() => {
      loader.aheadInFlight = loader.aheadInFlight - 1
      loader.onAhead()
    })
    ->ignore
  | None => ()
  }

// The read that takes what a run misses now. The run at the front is alone, so
// what it asks for in one go is all there is to collect. Those ahead wait
// together.
let nextRead = (loader: t, ~isAhead) =>
  switch isAhead ? loader.nextAhead : loader.nextFront {
  | Some(read) => read
  | None =>
    let read = makeRead(~isAhead)
    if isAhead {
      loader.nextAhead = Some(read)
      loader.onAhead()
    } else {
      loader.nextFront = Some(read)
      loader.frontRead = Some(read)
      onNextMicrotask(() => {
        loader.nextFront = None
        loader->send(read)->Promise.ignore
      })
    }
    read
  }

let readsInFlight = (loader: t, table) =>
  switch loader.inFlight->Map.get(table) {
  | Some(reads) => reads
  | None =>
    let reads = Map.make()
    loader.inFlight->Map.set(table, reads)
    reads
  }

let addMiss = (loader: t, ~isAhead, ~table, ~key, miss) => {
  let read = loader->nextRead(~isAhead)
  read.misses->Array.push(miss)->ignore
  read.keys->Array.push((table, key))->ignore
  let reads = loader->readsInFlight(table)
  reads->Map.set(key, read)
  read
}

type missedRow =
  // It is in the table now.
  | AtHand
  | InRead(read)

// Where the row the front missed comes from.
let bringRow = (loader: t, ~table: InMemoryTable.Entity.t, ~entityKey, entityId) =>
  switch loader->inFlightOf(~table, ~key=entityKey) {
  | Some(read) => InRead(read)
  | None =>
    if loader->findRow(~table, entityId) {
      AtHand
    } else {
      InRead(loader->addMiss(~isAhead=false, ~table, ~key=entityKey, ById({table, entityId})))
    }
  }

let bringFilter = (loader: t, ~isAhead, ~table, ~filterKey, filter) =>
  loader->addMiss(~isAhead, ~table, ~key="?" ++ filterKey, ByFilter({table, filter}))

let findTable = (loader: t, ~entityConfig, ~scope) =>
  switch loader.tables->Map.get(entityConfig) {
  | Some(byScope) => byScope->Map.get(scope)
  | None => None
  }

let setTable = (loader: t, table: InMemoryTable.Entity.t) => {
  let {entityConfig, scope} = table
  switch loader.tables->Map.get(entityConfig) {
  | Some(byScope) => byScope->Map.set(scope, table)
  | None => loader.tables->Map.set(entityConfig, Map.fromArray([(scope, table)]))
  }
}

let tableOf = (loader: t, ~entityConfig, ~scope) =>
  switch loader->findTable(~entityConfig, ~scope) {
  | Some(table) => table
  | None =>
    let {hostState} = loader
    let table = switch loader.stage {
    | BatchRuns => hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
    | AheadOfBatch =>
      let table = InMemoryTable.Entity.make(~entityConfig, ~scope, ~keepsEveryChange=false)
      // Rust has what the batches before the running one changed.
      switch hostState->InMemoryStore.findInMemTable(~entityConfig, ~scope) {
      | Some(running) =>
        running
        ->InMemoryTable.Entity.changesSoFar
        ->Array.forEach(change => table->InMemoryTable.Entity.takeOver(change))
      | None => ()
      }
      table
    | BatchIsOver => InMemoryTable.Entity.make(~entityConfig, ~scope, ~keepsEveryChange=false)
    }
    loader->setTable(table)
    table
  }

// The loader that reads for the runs that were given this one.
let rec current = (loader: t) =>
  switch loader.joined {
  | Some(loader) => loader->current
  | None => loader
  }

// The batch of the events the loaders read for runs now: their tables are its own, and
// the first loader reads for all of it. Of two tables for the same rows, which chains
// only share of a cross-chain entity, the first's is taken: the filters of the others'
// events are to be asked for again.
let startBatch = (loaders: array<t>, ~hostState) => {
  let batch = switch loaders->Array.get(0) {
  | Some(first) => first
  | None => make(~hostState, ~stage=BatchRuns)
  }
  batch.stage = BatchRuns
  loaders->Array.forEach(loader => {
    loader.tables->Map.forEach(byScope =>
      byScope->Map.forEach(
        table => {
          let {entityConfig, scope} = table
          if loader === batch {
            hostState->InMemoryStore.useInMemTable(table)
          } else if batch->findTable(~entityConfig, ~scope) === None {
            hostState->InMemoryStore.useInMemTable(table)
            batch->setTable(table)
            batch.inFlight->Map.set(table, loader->readsInFlight(table))
          }
        },
      )
    )
    loader->sendAhead
    if loader !== batch {
      loader.stage = BatchIsOver
      loader.joined = Some(batch)
    }
  })
  batch
}

// Has the rows of a filter in the table by the time the front asks for them.
let bringFilterAhead = (loader: t, ~table: InMemoryTable.Entity.t, filter) => {
  let filterKey = filter->filterKeyOf(~table)
  if (
    !(table->InMemoryTable.Entity.hasIndex)(filterKey) &&
    loader->filterInFlight(~table, ~filterKey) === None
  ) {
    loader->bringFilter(~isAhead=true, ~table, ~filterKey, filter)->ignore
  }
}

// Settled once the reads a run at the front left unawaited are over, for the
// run after it to find their rows.
let rec frontReadsLanded = async (loader: t) =>
  switch loader.frontRead {
  | Some({landed}) =>
    try await landed catch {
    | _ => ()
    }
    await loader->frontReadsLanded
  | None => ()
  }
