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
  mutable seconds: float,
  // The read of a run in order that failed, which ends the batch.
  mutable failure: option<exn>,
}

let make = (~hostState): t => {
  hostState,
  inFlight: Map.make(),
  nextInOrder: None,
  nextAhead: None,
  seconds: 0.,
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

let tableOf = (loader: t, miss: HandlerAttempt.miss) =>
  switch miss {
  | ById({entityConfig, scope}) | ByFilter({entityConfig, scope}) =>
    loader.hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
  }

let filterKeyOf = (filter, ~entityConfig: Internal.entityConfig) =>
  filter->EntityFilter.toString(~table=entityConfig.table)

let keyOf = (~table: InMemoryTable.Entity.t, miss: HandlerAttempt.miss) =>
  switch miss {
  | ById({entityId}) => table.entityIdToKey(entityId)
  | ByFilter({entityConfig, filter}) => "?" ++ filter->filterKeyOf(~entityConfig)
  }

let inFlightOf = (loader: t, ~table, ~key) =>
  switch loader.inFlight->Map.get(table) {
  | Some(reads) => reads->Map.get(key)
  | None => None
  }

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
      Promise.reject(exn)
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
let putRows = (hostState, ~table, ~entityConfig, rows) =>
  hostState
  ->HostState.runtime
  ->Storage.readRowsOrThrow(~entityConfig, ~conditions=[], rows)
  ->Array.forEach(entity =>
    table->InMemoryTable.Entity.initValue(
      ~entityId=entity.id->EntityId.unsafeOfString,
      ~entity=Some(entity),
    )
  )

type wanted = {entityId: EntityId.t, wantedBy: option<int>}

// Puts what Rust knows of the ids into the table and returns the ids only
// storage can answer.
let find = (
  loader: t,
  ~table: InMemoryTable.Entity.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  wanted: array<wanted>,
) => {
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
    try loader.hostState->putRows(~table, ~entityConfig, rows) catch {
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
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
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
    | ById({entityConfig, scope, entityId}) =>
      let table = loader->tableOf(miss)
      let key = table.entityIdToKey(entityId)
      if !(table.latestEntityChangeById->Utils.Map.has(key)) {
        let group = switch groups->Map.get(table) {
        | Some(group) => group
        | None =>
          let group = {entityConfig, scope, wanted: [], seen: Utils.Set.make()}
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
  groups->Map.forEachWithKey(({entityConfig, scope, wanted}, table) =>
    loader
    ->find(~table, ~entityConfig, ~scope, wanted)
    ->Array.forEach(entityId =>
      unknown->Array.push(HandlerAttempt.ById({entityConfig, scope, entityId}))->ignore
    )
  )
  unknown
}

// What a storage read asks for: one read per table for the ids, and one per
// filter, filters of one shape on one field merged into one.
type action =
  | Ids({entityConfig: Internal.entityConfig, scope: Internal.chainScope, ids: array<EntityId.t>})
  | Filter({
      entityConfig: Internal.entityConfig,
      scope: Internal.chainScope,
      filter: EntityFilter.t,
    })

let actionsOf = (loader: t, misses: array<HandlerAttempt.miss>) => {
  let ids = Dict.make()
  let filters = Dict.make()
  misses->Array.forEach(miss =>
    switch miss {
    | ById({entityConfig, scope, entityId}) =>
      let groupKey = entityConfig.name ++ scope->scopeSuffix
      switch ids->Utils.Dict.dangerouslyGetNonOption(groupKey) {
      | Some((_, _, group)) => group->Array.push(entityId)->ignore
      | None => ids->Dict.set(groupKey, (entityConfig, scope, [entityId]))
      }
    | ByFilter({entityConfig, scope, filter}) =>
      let table = loader->tableOf(miss)
      if (
        !(table->InMemoryTable.Entity.hasIndex)(
          filter->EntityFilter.toString(~table=entityConfig.table),
        )
      ) {
        // Every filter gets its index before the rows land, so each row is
        // matched against all of them, whichever merged query brought it.
        table->InMemoryTable.Entity.addEmptyIndex(~filter, ~table=entityConfig.table)
        let groupKey =
          filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++ scope->scopeSuffix
        switch filters->Utils.Dict.dangerouslyGetNonOption(groupKey) {
        | Some((_, _, group)) => group->Array.push(filter)->ignore
        | None => filters->Dict.set(groupKey, (entityConfig, scope, [filter]))
        }
      }
    }
  )
  let actions = []
  ids->Utils.Dict.forEach(((entityConfig, scope, ids)) =>
    actions->Array.push(Ids({entityConfig, scope, ids}))->ignore
  )
  filters->Utils.Dict.forEach(((entityConfig, scope, filters)) =>
    filters
    ->EntityFilter.merge
    ->Array.forEach(filter => actions->Array.push(Filter({entityConfig, scope, filter}))->ignore)
  )
  actions
}

// Reads the misses from storage into the tables the batch has now: a read
// nobody awaited can land after the batch, when its rows are old.
let load = async (loader: t, misses) => {
  let {hostState} = loader
  let storage = hostState->HostState.storage
  let reads =
    loader
    ->actionsOf(misses)
    ->Array.map(action => {
      let (entityConfig, scope, filter, operation, whereSize) = switch action {
      | Ids({entityConfig, scope, ids}) => (
          entityConfig,
          scope,
          EntityFilter.byIds(ids->(Utils.magic: array<EntityId.t> => array<string>)),
          entityConfig->getOperation(~scope),
          ids->Array.length,
        )
      | Filter({entityConfig, scope, filter}) => (
          entityConfig,
          scope,
          filter,
          filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++ scope->scopeSuffix,
          filter->EntityFilter.valuesCount,
        )
      }
      let read: Runtime.rowsRead = {
        entity: entityConfig.index,
        chainId: ?(scope->Internal.chainScopeChainId),
        conditions: LoadFilter.make(
          ~filter=filter->EntityFilter.scoped(~table=entityConfig.table, ~scope),
          ~table=entityConfig.table,
          ~column=field => field.pgDbFieldName,
        ),
      }
      let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
      let storage = storage.entityStoreName(entityConfig)
      let timerRef = hostState->HostState.startStorageLoad(~storage, ~operation)
      (
        read,
        result => {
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
          hostState->HostState.endStorageLoad(
            timerRef,
            ~storage,
            ~operation,
            ~whereSize,
            ~size=rows->Array.length,
          )
        },
      )
    })
  if reads->Utils.Array.notEmpty {
    let clock = hostState->HostState.clock
    let timeRef = clock->Clock.readTimeRef
    let results = await hostState->HostState.readRows(reads->Array.map(((read, _)) => read))
    loader.seconds = loader.seconds +. clock->Clock.secondsSince(timeRef)
    reads->Array.forEachWithIndex(((_, land), index) => land(results->Array.getUnsafe(index)))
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
    | ByFilter({entityConfig, filter}) =>
      loader
      ->tableOf(miss)
      ->InMemoryTable.Entity.dropIndex(~filterKey=filter->filterKeyOf(~entityConfig))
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
let bring = (loader: t, attempt: HandlerAttempt.t, miss: HandlerAttempt.miss) => {
  let table = loader->tableOf(miss)
  let key = keyOf(~table, miss)
  switch loader->inFlightOf(~table, ~key) {
  | Some(read) => loader->settled(read, ~attempt)->Null.make
  | None =>
    let isUnknown = switch miss {
    | ById({entityConfig, scope, entityId}) if attempt.isInOrder =>
      loader
      ->find(~table, ~entityConfig, ~scope, [{entityId, wantedBy: attempt.item}])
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
    let entityConfig = entity->entityOf
    let table =
      hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope=chainId->Internal.chainScopeOf)
    hostState->putRows(~table, ~entityConfig, rows)
    absent->Array.forEach(entityId =>
      table->InMemoryTable.Entity.initValue(
        ~entityId=entityId->EntityId.unsafeOfString,
        ~entity=None,
      )
    )
  })
  storageReads->Array.forEach(({entity, ?chainId, ids, rows, seconds}) => {
    let entityConfig = entity->entityOf
    hostState->HostState.recordStorageLoad(
      ~storage=(hostState->HostState.storage).entityStoreName(entityConfig),
      ~operation=entityConfig->getOperation(~scope=chainId->Internal.chainScopeOf),
      ~seconds,
      ~whereSize=ids,
      ~size=rows,
    )
  })
}
