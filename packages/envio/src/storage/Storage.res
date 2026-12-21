let storeName = (store: StorageClient.store) =>
  switch store {
  | Postgres => "postgres"
  | ClickHouse => "clickhouse"
  }

let postgresName = Postgres->storeName

let effectCacheRecordsOf = (stored: array<StorageClient.storedEffectCache>) => {
  let cache = Dict.make()
  stored->Array.forEach(({effectName, ?chainId, tableName, rows}) =>
    cache->Dict.set(
      tableName,
      (
        {
          effectName,
          scope: switch chainId {
          | Some(chainId) => Chain(chainId)
          | None => CrossChain
          },
          tableName,
          count: rows,
        }: Persistence.effectCacheRecord
      ),
    )
  )
  cache
}

// Right at the project root.
let defaultCacheDir = () => NodeJs.Path.resolve([".envio", "cache"])

// A failed operation crosses as what it was doing, with the store's error as
// its `cause`; a failure the server raised, or one standing in for it, carries
// its SQLSTATE as the message of the cause.
let causeOf = exn =>
  switch exn->JsExn.anyToExnInternal {
  | JsExn(error) =>
    (error->(Utils.magic: JsExn.t => {"cause": Nullable.t<unknown>}))["cause"]->Nullable.toOption
  | _ => None
  }

// What the addon reports a lost connection as, whatever the server or the
// socket said.
let connectionLostCode = "08006"

let isConnectionLost = exn =>
  exn->causeOf->Option.flatMap(cause => cause->JsExn.anyToExnInternal->Utils.exnMessage) ===
    Some(connectionLostCode)

// Only for an operation that lands the same however often it runs.
let throwConnectionLostOr = (exn, ~otherwise) =>
  exn->isConnectionLost
    ? throw(Persistence.ConnectionLost(exn->Utils.exnMessage->Option.getOr("")))
    : otherwise(exn)

// A rollback's ids in the entity's own representation.
let rollbackRemovedIdSchema: Table.table => S.t<EntityId.t> = Utils.WeakMap.memoize(table =>
  S.object(s => s.field(Table.idFieldName, table->Table.getIdSchema))
)

// A change set is the entity's fields, then each change's checkpoint and 1
// for a change that deletes the entity.
let changeColumns: array<Staging.column> = [
  {name: EntityHistory.checkpointIdFieldName, kind: I64, isNullable: false},
  {name: EntityHistory.changeFieldName, kind: F64, isNullable: false},
]

// Fills a stage the addon lent for `rows`, handing it back once every value
// is in, or abandoning it if one is refused.
let stageOrThrow = (arena, ~columns, ~rows, fill) => {
  let stage = arena->Staging.begin(~rows, ~columns)
  try {
    fill(stage)
    stage->Staging.commit
  } catch {
  | exn =>
    stage->Staging.abort
    throw(exn)
  }
}

// Rows of a fixed layout, each value read off the item by its column's name.
let stageRowsOrThrow = (arena, ~writers, items: array<dict<unknown>>) =>
  arena->stageOrThrow(~columns=writers->StagedRows.columnsOf, ~rows=items->Array.length, stage =>
    items->Array.forEachWithIndex((item, row) =>
      writers->Array.forEachWithIndex(
        ({field}: StagedRows.writer, column) =>
          stage->StagedRows.writeField(~writers, ~column, ~row, item->Dict.getUnsafe(field.name)),
      )
    )
  )

// Every change a group made, in order: what a set wrote, or the id a delete
// removed. Each store reads what it keeps off the same rows.
let stageChangesOrThrow = (
  arena,
  ~writers,
  ~changes: array<Change.t<Internal.entity>>,
  ~checkpointIdOf: Change.t<Internal.entity> => Internal.checkpointId,
) => {
  let fields = writers->Array.length
  arena->stageOrThrow(
    ~columns=writers->StagedRows.columnsOf->Array.concat(changeColumns),
    ~rows=changes->Array.length,
    stage =>
      changes->Array.forEachWithIndex((change, row) => {
        let entityId = change->Change.getEntityId->(Utils.magic: EntityId.t => unknown)
        switch change {
        | Set({entity}) =>
          let values = entity->(Utils.magic: Internal.entity => dict<unknown>)
          writers->Array.forEachWithIndex(
            ({field}: StagedRows.writer, column) =>
              stage->StagedRows.writeField(
                ~writers,
                ~column,
                ~row,
                field.name === Table.idFieldName ? entityId : values->Dict.getUnsafe(field.name),
              ),
          )
        | Delete(_) =>
          writers->Array.forEachWithIndex(
            ({field}: StagedRows.writer, column) =>
              if field.name === Table.idFieldName {
                stage->StagedRows.writeField(~writers, ~column, ~row, entityId)
              } else {
                stage->Staging.writeDeletedValue(~column, ~row, %raw(`undefined`))
              },
          )
        }
        stage->Staging.writeValue(
          ~column=fields,
          ~row,
          change->checkpointIdOf->(Utils.magic: bigint => unknown),
        )
        stage->Staging.writeValue(
          ~column=fields + 1,
          ~row,
          switch change {
          | Set(_) => 0.
          | Delete(_) => 1.
          }->(Utils.magic: float => unknown),
        )
      }),
  )
}

let make = (
  ~client: StorageClient.t,
  // Where the effect cache is dumped to and uploaded from.
  ~cacheDir: option<NodeJs.Path.t>=?,
): Persistence.storage => {
  let cacheDirPath = cacheDir->Option.getOr(defaultCacheDir())

  let layouts = client->StorageClient.layouts
  let entityIndexByName = Dict.make()
  layouts.entities->Array.forEachWithIndex((layout, index) =>
    entityIndexByName->Dict.set(layout.name, index)
  )

  let loadOrThrow = async (~filter: EntityFilter.t, ~table: Table.table) => {
    let conditions = LoadFilter.make(~filter, ~table, ~column=field => field.pgDbFieldName)
    let loading = switch entityIndexByName->Utils.Dict.dangerouslyGetNonOption(table.tableName) {
    | Some(entity) => client->StorageClient.loadWhere(~entity, ~conditions)
    | None => client->StorageClient.loadEffectCache(~table=table.tableName, ~conditions)
    }
    switch await loading {
    | exception exn =>
      exn->throwConnectionLostOr(~otherwise=exn =>
        throw(
          Persistence.StorageError({
            message: `Failed loading "${table.tableName}" from storage by ${conditions->LoadFilter.describe}.`,
            reason: exn,
          }),
        )
      )
    | rows =>
      try rows->S.parseOrThrow(table->Table.pgEntityRowsSchema) catch {
      | exn =>
        throw(
          Persistence.StorageError({
            message: `Failed to parse "${table.tableName}" loaded from storage by ${conditions->LoadFilter.describe}.`,
            reason: exn,
          }),
        )
      }
    }
  }

  // The physical columns a filter reads, deduped and in first-seen order.
  // Unknown field names are left to `loadOrThrow`, which reports them properly.
  let filterColumns = (~table: Table.table, ~filters: array<EntityFilter.t>) => {
    let queryFields = table->Table.queryFields
    let columns = []
    let seen = Utils.Set.make()
    filters->Array.forEach(filter =>
      filter
      ->EntityFilter.entries
      ->Utils.Dict.forEachWithKey((_, fieldName) =>
        switch queryFields->Utils.Dict.dangerouslyGetNonOption(fieldName) {
        | Some({pgDbFieldName}) =>
          if !(seen->Utils.Set.has(pgDbFieldName)) {
            seen->Utils.Set.add(pgDbFieldName)->ignore
            columns->Array.push(pgDbFieldName)->ignore
          }
        | None => ()
        }
      )
    )
    columns
  }

  let ensureQueryIndexes = async (
    ~entityConfig: Internal.entityConfig,
    ~scope: Internal.chainScope,
    ~filters: array<EntityFilter.t>,
  ) =>
    switch client->StorageClient.ensureQueryIndexes(
      ~entity=entityConfig.index,
      ~chainId=scope->Internal.chainScopeChainId->Null.fromOption,
      ~columns=filterColumns(~table=entityConfig.table, ~filters),
    ) {
    | Value(building) => await building
    | Null => ()
    }

  let dumpEffectCache = () =>
    client->StorageClient.dumpEffectCache(cacheDirPath->NodeJs.Path.toString)

  let reset = () => client->StorageClient.reset

  let registerEffects = async (~effects) =>
    switch await client->StorageClient.registerEffects(effects) {
    | registered => registered
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  let readPendingDeliveries = async (~effectId, ~chainId, ~after, ~limit) =>
    switch await client->StorageClient.readPendingDeliveries(
      ~effectId,
      ~chainId,
      ~after=after
      ->Option.map(((checkpointId, index)): StorageClient.deliveryKey => {checkpointId, index})
      ->Nullable.fromOption,
      ~limit,
    ) {
    | rows => rows
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  let countPendingDeliveries = async (~effectId, ~chainId, ~after, ~upTo) =>
    switch await client->StorageClient.countPendingDeliveries(
      ~effectId,
      ~chainId,
      ~after=after
      ->Option.map(((checkpointId, index)): StorageClient.deliveryKey => {checkpointId, index})
      ->Nullable.fromOption,
      ~upTo,
    ) {
    | count => count
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  // The updates land the same however often they are sent.
  let recordDeliveryOutcomes = async (~succeeded, ~failed, ~givenUp) =>
    switch await client->StorageClient.recordDeliveryOutcomes(~succeeded, ~failed, ~givenUp) {
    | () => ()
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  let close = () => client->StorageClient.close

  {
    name: postgresName,
    entityStoreName: entityConfig =>
      (layouts.entities->Array.getUnsafe(entityConfig.index)).home->Option.mapOr(
        postgresName,
        storeName,
      ),
    loadOrThrow,
    ensureQueryIndexes,
    dumpEffectCache,
    reset,
    registerEffects,
    readPendingDeliveries,
    countPendingDeliveries,
    recordDeliveryOutcomes,
    close,
  }
}

type stager = (
  ~batch: Batch.t,
  ~rawEvents: array<Internal.rawEvent>,
  ~updatedEntities: array<Persistence.updatedEntity>,
  ~deliveries: array<Persistence.delivery>,
  ~effectCaches: array<Persistence.updatedEffectCache>,
) => Runtime.staged

// What a batch's handlers left to write, staged into the arenas the runtime
// commits from. The rows of each store are timed apart, so each store's
// write is charged for staging what it keeps: an entity both keep is staged
// once for the two.
let makeStager = (client: StorageClient.t): stager => {
  let layouts = client->StorageClient.layouts
  let entityWriters = layouts.entities->Array.map(layout => layout.fields->StagedRows.writersOf)
  let rawEventWriters = layouts.rawEvents->StagedRows.writersOf
  let effectCacheWriters = layouts.effectCache->StagedRows.writersOf
  let deliveryWriters = layouts.deliveries->StagedRows.writersOf

  let stageRows = (~table, ~writers, items) =>
    client
    ->StorageClient.arena((~rows) => client->StorageClient.beginRows(~table, ~rows))
    ->stageRowsOrThrow(~writers, items)

  // A value a store can't take is reported as the store's own refusal: the
  // store of record's, for an entity it keeps.
  let changesErrorOf = (entityConfig: Internal.entityConfig, exn) => Persistence.StorageError({
    message: entityConfig.storage.postgres
      ? `Failed to insert items into table "${entityConfig.table.tableName}"`
      : `Failed to convert items for ClickHouse table "${EntityHistory.historyTableName(
            ~entityName=entityConfig.name,
            ~entityIndex=entityConfig.index,
          )}"`,
    reason: exn->Utils.prettifyExn,
  })

  (
    ~batch: Batch.t,
    ~rawEvents: array<Internal.rawEvent>,
    ~updatedEntities: array<Persistence.updatedEntity>,
    ~deliveries: array<Persistence.delivery>,
    ~effectCaches: array<Persistence.updatedEffectCache>,
  ): Runtime.staged => {
    let handles = []
    let staged = handle => {
      handles->Array.push(handle)
      handle
    }
    let stagingStarted = Performance.now()
    let clickHouseStagingSeconds = ref(0.)
    let clickHouseOnlyStagingSeconds = ref(0.)
    try {
      let rawEvents = switch rawEvents {
      | [] => None
      | rawEvents =>
        try stageRows(
          ~table=RawEvents,
          ~writers=rawEventWriters,
          rawEvents->(Utils.magic: array<Internal.rawEvent> => array<dict<unknown>>),
        )
        ->staged
        ->Some catch {
        | exn =>
          throw(
            Persistence.StorageError({
              message: `Failed to insert items into table "${InternalTable.RawEvents.table.tableName}"`,
              reason: exn->Utils.prettifyExn,
            }),
          )
        }
      }
      let deliveries = switch deliveries {
      | [] => None
      | deliveries =>
        try stageRows(
          ~table=Deliveries,
          ~writers=deliveryWriters,
          deliveries->Array.map(delivery =>
            dict{
              "chain_id": delivery.chainId->(Utils.magic: ChainId.t => unknown),
              "checkpoint_id": delivery.checkpointId->(
                Utils.magic: Internal.checkpointId => unknown
              ),
              "delivery_index_in_checkpoint": delivery.index->(Utils.magic: int => unknown),
              "effect_id": delivery.effectId->(Utils.magic: int => unknown),
              "is_rollback_boundary": delivery.isRollbackBoundary->(Utils.magic: bool => unknown),
              "input": delivery.input->(Utils.magic: string => unknown),
            }
          ),
        )
        ->staged
        ->Some catch {
        | exn =>
          throw(
            Persistence.StorageError({
              message: `Failed to insert items into table "envio_deliveries"`,
              reason: exn->Utils.prettifyExn,
            }),
          )
        }
      }
      let changes = updatedEntities->Array.filterMap(({entityConfig, scope, changes}) =>
        switch changes {
        | [] => None
        | changes =>
          let started = Performance.now()
          let handle = try client
          ->StorageClient.arena((~rows) =>
            client->StorageClient.beginChanges(~entity=entityConfig.index, ~rows)
          )
          ->stageChangesOrThrow(
            ~writers=entityWriters->Array.getUnsafe(entityConfig.index),
            ~changes,
            ~checkpointIdOf=change =>
              batch->Batch.checkpointIdOf(
                ~scope,
                ~chainId=change->Change.getChainId,
                ~block=change->Change.getBlock,
              ),
          )
          ->staged catch {
          | exn => throw(changesErrorOf(entityConfig, exn))
          }
          let seconds = started->Performance.secondsSince
          if entityConfig.storage.clickhouse {
            clickHouseStagingSeconds := clickHouseStagingSeconds.contents +. seconds
          }
          if !entityConfig.storage.postgres {
            clickHouseOnlyStagingSeconds := clickHouseOnlyStagingSeconds.contents +. seconds
          }
          Some(
            (
              {
                entity: entityConfig.index,
                chainId: ?(scope->Internal.chainScopeChainId),
                handle,
              }: Runtime.stagedChanges
            ),
          )
        }
      )
      // Never rolled back, so written outside the batch's commit.
      let effectCaches = effectCaches->Array.map(({
        table,
        itemSchema,
        items,
        shouldInitialize,
      }): Runtime.stagedEffectCache => {
        table: table.tableName,
        create: shouldInitialize,
        handle: try stageRows(
          ~table=EffectCache,
          ~writers=effectCacheWriters,
          items->Array.map(item =>
            item
            ->S.reverseConvertOrThrow(itemSchema)
            ->(Utils.magic: unknown => dict<unknown>)
          ),
        )->staged catch {
        | S.Raised(_) as exn =>
          throw(
            Persistence.StorageError({
              message: `Failed to convert items for table "${table.tableName}"`,
              reason: exn,
            }),
          )
        | exn =>
          throw(
            Persistence.StorageError({
              message: `Failed to insert items into table "${table.tableName}"`,
              reason: exn->Utils.prettifyExn,
            }),
          )
        },
      })
      {
        ?rawEvents,
        ?deliveries,
        changes,
        effectCaches,
        postgresStagingSeconds: stagingStarted->Performance.secondsSince -.
          clickHouseOnlyStagingSeconds.contents,
        clickhouseStagingSeconds: clickHouseStagingSeconds.contents,
      }
    } catch {
    | exn =>
      client->StorageClient.discardStaged(handles)
      throw(exn)
    }
  }
}

// The rows of an entity within a chain scope that `filter` names, as a
// handler reads them: what earlier batches wrote, whether storage holds it
// yet or not. `ConnectionLost` when the connection went, which a read can
// simply run again.
let readEntitiesOrThrow = async (
  client: StorageClient.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~filter: EntityFilter.t,
): array<Internal.entity> => {
  let table = entityConfig.table
  let conditions = LoadFilter.make(
    ~filter=filter->EntityFilter.scoped(~table, ~scope),
    ~table,
    ~column=field => field.pgDbFieldName,
  )
  switch await client->StorageClient.readEntities(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId->Null.fromOption,
    ~conditions,
  ) {
  | exception exn =>
    exn->throwConnectionLostOr(~otherwise=exn =>
      throw(
        Persistence.StorageError({
          message: `Failed loading "${table.tableName}" from storage by ${conditions->LoadFilter.describe}.`,
          reason: exn,
        }),
      )
    )
  | rows =>
    try rows
    ->(Utils.magic: array<dict<unknown>> => array<unknown>)
    ->S.parseOrThrow(table->Table.pgEntityRowsSchema)
    ->(Utils.magic: array<unknown> => array<Internal.entity>) catch {
    | exn =>
      throw(
        Persistence.StorageError({
          message: `Failed to parse "${table.tableName}" loaded from storage by ${conditions->LoadFilter.describe}.`,
          reason: exn,
        }),
      )
    }
  }
}

// Hands a run whose store is memory the rows it holds already: the test
// indexer's entities from before the run started. Before its first batch.
let seedEntitiesOrThrow = (
  client: StorageClient.t,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~entities: array<Internal.entity>,
) =>
  if entities->Utils.Array.notEmpty {
    let layouts = client->StorageClient.layouts
    let handle =
      client
      ->StorageClient.arena((~rows) =>
        client->StorageClient.beginChanges(~entity=entityConfig.index, ~rows)
      )
      ->stageChangesOrThrow(
        ~writers=(
          layouts.entities->Array.getUnsafe(entityConfig.index)
        ).fields->StagedRows.writersOf,
        ~changes=entities->Array.map((entity): Change.t<Internal.entity> => Set({
          entityId: entity.id->EntityId.unsafeOfString,
          entity,
          chainId: Change.noChainId,
          block: LoadedFromDb,
        })),
        ~checkpointIdOf=_ => 0n,
      )
    client->StorageClient.seedEntities(
      entityConfig.index,
      scope->Internal.chainScopeChainId->Null.fromOption,
      handle,
    )
  }

// The ids a rollback changed, in each entity's own representation: Postgres
// hands back a NUMERIC id as a string, not a bigint.
let rolledBackIds = (client: StorageClient.t, ~table: Table.table, ids) =>
  client
  ->StorageClient.read(ids)
  ->Array.map(row => row->S.parseOrThrow(rollbackRemovedIdSchema(table)))
