// Brings the rows a batch's runs miss into the batch's tables. The batch came
// with those Rust knew its handlers read. Of the others, Rust has most at hand,
// written or read by an earlier batch, or knows there are none, and hands them
// over at once. The rest are read from storage, every one missed until the runs
// have nothing left to do in one go. A row or a filter some read in flight
// brings is waited for, not read again.

type asked = {
  miss: HandlerAttempt.miss,
  // The batch's item whose run asked, None for an onRollback's.
  item: option<int>,
}

type read = {
  // Asked for by runs started ahead: on rows an earlier event may be about to
  // change, so what storage refuses of it is no error.
  isAhead: bool,
  asked: array<asked>,
  // What it brings, as `inFlight` has it.
  keys: array<(InMemoryTable.Entity.t, string)>,
  // Settled once the rows are in the tables.
  promise: promise<unit>,
  resolve: unit => unit,
  reject: exn => unit,
}

type t = {
  hostState: HostState.t,
  // By table, then by row key or `?` and filter key: the read bringing it.
  inFlight: Map.t<InMemoryTable.Entity.t, Map.t<string, read>>,
  // They take the misses made until the runs have nothing left to do, those of
  // the run in order apart: it must not fail with another's.
  mutable nextInOrder: option<read>,
  mutable nextAhead: option<read>,
  // The read of a run in order that failed, which ends the batch.
  mutable failure: option<exn>,
}

let make = (~hostState): t => {
  hostState,
  inFlight: Map.make(),
  nextInOrder: None,
  nextAhead: None,
  failure: None,
}

@val external setImmediate: (unit => unit) => unit = "setImmediate"

let scopeSuffix = (scope: Internal.chainScope) =>
  switch scope {
  | CrossChain => ""
  | Chain(chainId) => `.${chainId->ChainId.toString}`
  }

let getOperation = (entityConfig: Internal.entityConfig, ~scope) =>
  `${entityConfig.name}.get${scope->scopeSuffix}`

let filterKeyOf = (filter, ~table: InMemoryTable.Entity.t) =>
  filter->EntityFilter.toString(~table=table.entityConfig.table)

// The table a miss is of, and what it lacks there: a row's key, or `?` and the
// filter's.
let placeOf = (miss: HandlerAttempt.miss) =>
  switch miss {
  | ById({table, entityId}) => (table, table.entityIdToKey(entityId))
  | ByFilter({table, filter}) => (table, "?" ++ filter->filterKeyOf(~table))
  }

let inFlightOf = (loader: t, ~table, ~key) =>
  switch loader.inFlight->Map.get(table) {
  | Some(reads) => reads->Map.get(key)
  | None => None
  }

// A failed read as the handler that made it gets it: a JavaScript error.
let toHandlerError = exn =>
  switch exn {
  | Persistence.StorageError({reason}) => reason
  | exn => exn
  }->Utils.prettifyExn

// Settled once the read is over. One started ahead may fail for what it asked,
// which is nothing to the run in order: it asks again on its own. A run already
// kept left the read unawaited, so nothing hears that the indexer stopped.
let settled = (loader: t, read: read, ~attempt: HandlerAttempt.t) =>
  read.promise->Promise.catch(exn =>
    if read.isAhead && attempt.isInOrder {
      Promise.resolve()
    } else if attempt.isKept && loader.hostState->HostState.isStopped {
      HandlerAttempt.never()
    } else {
      // What failed may be what another run asked for in the same read, so one
      // started ahead that catches the error isn't to be kept.
      if !attempt.isInOrder {
        attempt.isAborted = true
      }
      Promise.reject(exn->toHandlerError)
    }
  )

let filterPending = (loader: t, attempt, ~table, ~filterKey) =>
  loader
  ->inFlightOf(~table, ~key="?" ++ filterKey)
  ->Option.map(read => loader->settled(read, ~attempt))

let failWith = (loader: t, exn) => {
  loader.failure = Some(exn)
  throw(exn)
}

// Puts the rows of a table Rust handed over into it.
let putRows = (
  hostState,
  ~table: InMemoryTable.Entity.t,
  ~put=InMemoryTable.Entity.initValue,
  rows,
) =>
  hostState
  ->HostState.runtime
  ->Storage.readRowsOrThrow(~entityConfig=table.entityConfig, ~conditions=[], rows)
  ->Array.forEach(entity =>
    table->put(~entityId=entity.id->EntityId.unsafeOfString, ~entity=Some(entity))
  )

type wanted = {entityId: EntityId.t, wantedBy: option<int>}

// Puts what Rust knows of the ids into the table and returns the ids only
// storage can answer.
let find = (loader: t, ~table: InMemoryTable.Entity.t, wanted: array<wanted>) => {
  let {entityConfig, scope} = table
  let runtime = loader.hostState->HostState.runtime
  let {?rows, unknown} =
    runtime->Runtime.findRows(
      ~entity=entityConfig.index,
      ~chainId=scope->Internal.chainScopeChainId,
      ~ids=wanted->Array.map(({entityId}) =>
        entityId->LoadFilter.idTextOrThrow(~table=entityConfig.table)
      ),
      ~items=wanted->Array.map(({wantedBy}) => wantedBy->Option.getOr(-1)),
    )
  switch rows {
  | Some(rows) =>
    try loader.hostState->putRows(~table, rows) catch {
    | exn => loader->failWith(exn)
    }
  | None => ()
  }
  // Every id neither found, and so in the table by now, nor unknown has no row.
  let nextUnknown = ref(0)
  wanted->Array.forEachWithIndex(({entityId}, position) =>
    if unknown->Array.get(nextUnknown.contents) === Some(position) {
      nextUnknown := nextUnknown.contents + 1
    } else {
      table->InMemoryTable.Entity.initValue(~entityId, ~entity=None)
    }
  )
  unknown->Array.map(position => (wanted->Array.getUnsafe(position)).entityId)
}

type idGroup = {
  wanted: array<wanted>,
  seen: Utils.Set.t<string>,
}

// `find` for every miss of a row, all of an entity's at once: the misses only
// storage can answer.
let findAll = (loader: t, asked: array<asked>) => {
  let groups: Map.t<InMemoryTable.Entity.t, idGroup> = Map.make()
  let unknown = []
  asked->Array.forEach(({miss, item}) =>
    switch miss {
    | ByFilter(_) => unknown->Array.push(miss)->ignore
    | ById({table, entityId}) =>
      let key = table.entityIdToKey(entityId)
      if !(table.latestEntityChangeById->Utils.Map.has(key)) {
        let group = switch groups->Map.get(table) {
        | Some(group) => group
        | None =>
          let group = {wanted: [], seen: Utils.Set.make()}
          groups->Map.set(table, group)
          group
        }
        if !(group.seen->Utils.Set.has(key)) {
          group.seen->Utils.Set.add(key)->ignore
          group.wanted->Array.push({entityId, wantedBy: item})->ignore
        }
      }
    }
  )
  groups->Map.forEachWithKey(({wanted}, table) =>
    loader
    ->find(~table, wanted)
    ->Array.forEach(entityId => unknown->Array.push(HandlerAttempt.ById({table, entityId}))->ignore)
  )
  unknown
}

// What a storage read asks for: one read per table for the ids, and one per
// filter, filters of one shape on one field merged into one.
type action =
  | Ids({table: InMemoryTable.Entity.t, ids: array<EntityId.t>})
  | Filter({table: InMemoryTable.Entity.t, filter: EntityFilter.t})

let actionsOf = (misses: array<HandlerAttempt.miss>) => {
  let ids: Map.t<InMemoryTable.Entity.t, array<EntityId.t>> = Map.make()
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
          table.entityConfig->getOperation(~scope=table.scope),
          ids->Array.length,
        )
      | Filter({table, filter}) => (
          table,
          filter,
          filter->EntityFilter.toOperationKey(~entityName=table.entityConfig.name) ++
            table.scope->scopeSuffix,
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
  let promise = Promise.make((resolve, reject) => {
    resolveRef := resolve
    rejectRef := reject
  })
  // Handled by whatever waits on it, which may be nothing by then.
  promise->Promise.catch(_ => Promise.resolve())->ignore
  {isAhead, asked: [], keys: [], promise, resolve: resolveRef.contents, reject: rejectRef.contents}
}

let addTo = (loader: t, read: read, ~table, ~key, asked) => {
  read.asked->Array.push(asked)->ignore
  read.keys->Array.push((table, key))->ignore
  let reads = switch loader.inFlight->Map.get(table) {
  | Some(reads) => reads
  | None =>
    let reads = Map.make()
    loader.inFlight->Map.set(table, reads)
    reads
  }
  reads->Map.set(key, read)
}

// The read is over: what it was to bring is in the tables, or can be asked for
// again.
let endRead = (loader: t, read: read) =>
  read.keys->Array.forEach(((table, key)) =>
    switch loader.inFlight->Map.get(table) {
    | Some(reads) => reads->Map.delete(key)->ignore
    | None => ()
    }
  )

let land = (loader: t, read: read) => {
  loader->endRead(read)
  read.resolve()
}

let fail = (loader: t, read: read, exn) => {
  if !read.isAhead {
    loader.failure = Some(exn)
  }
  loader->endRead(read)
  read.asked->Array.forEach(({miss}) =>
    switch miss {
    | ById(_) => ()
    | ByFilter({table, filter}) =>
      table->InMemoryTable.Entity.dropIndex(~filterKey=filter->filterKeyOf(~table))
    }
  )
  read.reject(exn)
}

let loadInto = (loader: t, read: read, ~misses) =>
  loader
  ->load(misses)
  ->Promise.thenResolve(() => loader->land(read))
  ->Promise.catch(exn => {
    loader->fail(read, exn)
    Promise.resolve()
  })
  ->ignore

let start = (loader: t, read: read) => {
  if read.isAhead {
    loader.nextAhead = None
  } else {
    loader.nextInOrder = None
  }
  switch loader->findAll(read.asked) {
  | [] => loader->land(read)
  | misses => loader->loadInto(read, ~misses)
  | exception exn => loader->fail(read, exn)
  }
}

// What a run waits for to have the row or rows it missed. Null when Rust had
// them at hand, for a run in order: one started ahead has others missing rows
// too, and waits to look for them together.
let bringOnce = (loader: t, attempt: HandlerAttempt.t, miss: HandlerAttempt.miss) => {
  let (table, key) = miss->placeOf
  switch loader->inFlightOf(~table, ~key) {
  | Some(read) => loader->settled(read, ~attempt)->Null.make
  | None =>
    let isUnknown = switch miss {
    | ById({entityId}) if attempt.isInOrder =>
      loader
      ->find(~table, [{entityId, wantedBy: attempt.item}])
      ->Utils.Array.notEmpty
    | ById(_) | ByFilter(_) => true
    }
    if isUnknown {
      let read = switch attempt.isInOrder ? loader.nextInOrder : loader.nextAhead {
      | Some(read) => read
      | None =>
        let read = makeRead(~isAhead=!attempt.isInOrder)
        if attempt.isInOrder {
          loader.nextInOrder = Some(read)
        } else {
          loader.nextAhead = Some(read)
        }
        setImmediate(() => loader->start(read))
        read
      }
      loader->addTo(read, ~table, ~key, {miss, item: attempt.item})
      loader->settled(read, ~attempt)->Null.make
    } else {
      Null.null
    }
  }
}

let bring = (loader: t, attempt: HandlerAttempt.t, miss) => {
  let pending = loader->bringOnce(attempt, miss)
  if pending !== Null.null {
    attempt.lastRead = pending
  }
  pending
}

// Waits for the reads a run that is over left unawaited, for the run again to
// find their rows.
let rec landLeftReads = async (attempt: HandlerAttempt.t) =>
  if attempt.openCalls > 0 {
    switch attempt.lastRead->Null.toOption {
    | Some(read) =>
      attempt.lastRead = Null.null
      try await read catch {
      | _ => ()
      }
      await attempt->landLeftReads
    | None => ()
    }
  }

// Puts the rows the batch came with into its tables, before any run.
let putBatchRows = (
  hostState: HostState.t,
  ~rows: array<Runtime.rowsOfBatch>,
  ~storageReads: array<Runtime.storageRead>,
) => {
  let entityOf = index =>
    (hostState->HostState.config).userEntities
    ->Array.find(entityConfig => entityConfig.index === index)
    ->Option.getOrThrow
  rows->Array.forEach(({entity, ?chainId, rows, absent}) => {
    let table =
      hostState->InMemoryStore.getInMemTable(
        ~entityConfig=entity->entityOf,
        ~scope=chainId->Internal.chainScopeOf,
      )
    hostState->putRows(~table, ~put=InMemoryTable.Entity.bring, rows)
    absent->Array.forEach(entityId =>
      table->InMemoryTable.Entity.bring(~entityId=entityId->EntityId.unsafeOfString, ~entity=None)
    )
  })
  storageReads->Array.forEach(({entity, ?chainId, ids, rows, time}) => {
    let entityConfig = entity->entityOf
    hostState->HostState.recordStorageRead(
      ~storage=(hostState->HostState.storage).entityStoreName(entityConfig),
      ~operation=entityConfig->getOperation(~scope=chainId->Internal.chainScopeOf),
      ~time,
      ~whereSize=ids,
      ~size=rows,
    )
  })
}
