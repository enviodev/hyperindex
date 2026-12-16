let storeName = (store: StorageClient.store) =>
  switch store {
  | Postgres => "postgres"
  | ClickHouse => "clickhouse"
  }

let postgresName = Postgres->storeName

let postgresOptions = (
  ~db: IndexerEnv.db,
  ~pgSchema=db.schema,
  ~hasura=?,
  ~maxConnections=db.maxConnections,
  ~isolated=false,
  ~port=db.port,
): StorageClient.postgresOptions => {
  {
    host: db.host,
    port,
    user: db.user,
    password: db.password,
    database: db.database,
    ssl: db.sslMode,
    maxConnections,
    // What pg_stat_activity, and a pooler's or provider's list of who is
    // connected, shows the indexer's connections as.
    applicationName: `hyperindex/${Utils.EnvioPackage.value.version}`,
    pgSchema,
    ?hasura,
    isolated,
  }
}

// One client per storage: the config it was created with decides every table
// and every statement the addon builds. Without one it keeps no entities.
let makeClient = (
  ~logger: Logger.t,
  ~config: option<Config.t>=?,
  ~postgres: StorageClient.postgresOptions,
  ~clickhouse: option<StorageClient.clickHouseOptions>=?,
): StorageClient.t =>
  StorageClient.make(
    {postgres, ?clickhouse},
    ~config=?config->Option.map(config => config.native),
    ~logger,
  )

let boundsOfFrontier = (frontier: Frontier.t): StorageClient.bounds => {
  chainIds: frontier->Frontier.chainIds,
  checkpointIds: frontier->Frontier.chainIds->Array.map(chainId => frontier->Frontier.get(chainId)),
}

let bounds = ({byChain}: CheckpointSequence.checkpointBoundsByChain) => byChain->boundsOfFrontier

let progress = (chain: InternalTable.Chains.progressedChain): StorageClient.progress => {
  chainId: chain.chainId,
  progressBlock: chain.progressBlockNumber,
  progressBlockTime: ?chain.progressBlockTime,
  eventsProcessed: chain.totalEventsProcessed,
  sourceBlock: chain.sourceBlockNumber,
}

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

let storageErrorOf = exn =>
  switch exn->causeOf {
  | Some(cause) =>
    Persistence.StorageError({
      message: exn->Utils.exnMessage->Option.getOr(""),
      reason: cause->JsExn.anyToExnInternal,
    })
  | None => exn
  }

// The chain a rollback row belongs to, read from the chain-id column both
// rollback queries select. None for a cross-chain entity, which has no column.
let rollbackChainIdSchema: Table.table => option<S.t<ChainId.t>> = Utils.WeakMap.memoize(table =>
  table
  ->Table.getChainIdField
  ->Option.map(field => S.object(s => s.field(field->Table.getPgDbFieldName, ChainId.schema)))
)

// Both rollback queries must yield ids in the entity's own representation, or
// the two halves of the diff would disagree (Postgres hands back a NUMERIC id
// as a string, not a bigint).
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
  ~scope,
  ~changes: array<Change.t<Internal.entity>>,
  ~checkpoints: WriteCheckpoints.t,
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
          checkpoints
          ->WriteCheckpoints.idOf(
            ~scope,
            ~chainId=change->Change.getChainId,
            ~block=change->Change.getBlock,
          )
          ->(Utils.magic: bigint => unknown),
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
  let entityWriters = layouts.entities->Array.map(layout => layout.fields->StagedRows.writersOf)
  let rawEventWriters = layouts.rawEvents->StagedRows.writersOf
  let effectCacheWriters = layouts.effectCache->StagedRows.writersOf
  let deliveryWriters = layouts.deliveries->StagedRows.writersOf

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

  // Runs on a resumed indexer that is already ready, so handlers may be issuing
  // getWhere queries alongside it. Nothing here writes `ready_at`: the chains
  // already carry theirs.
  let ensureSchemaIndexes = (~chainIds) => client->StorageClient.ensureSchemaIndexes(chainIds)

  let finalizeBackfill = (~chainIds, ~readyAt: Date.t) =>
    client->StorageClient.finalizeBackfill(chainIds, readyAt->Date.getTime)

  let dumpEffectCache = () =>
    client->StorageClient.dumpEffectCache(cacheDirPath->NodeJs.Path.toString)

  let reset = () => client->StorageClient.reset

  let chainMeta = (chainsData: dict<InternalTable.Chains.metaFields>) =>
    chainsData
    ->Dict.toArray
    ->Array.map(((chainId, meta)): StorageClient.chainMeta => {
      chainId: chainId->ChainId.normalizeOrThrow,
      firstEventBlock: ?(meta.firstEventBlockNumber->Null.toOption),
      bufferBlock: meta.latestFetchedBlockNumber,
      readyAt: ?(meta.timestampCaughtUpToHeadOrEndblock->Null.toOption->Option.map(Date.getTime)),
      isHyperSync: meta.isHyperSync,
    })

  let readFrontier = async () =>
    switch await client->StorageClient.readFrontier {
    | {chainIds, checkpointIds} =>
      chainIds
      ->Array.mapWithIndex((chainId, index) => (chainId, checkpointIds->Array.getUnsafe(index)))
      ->Frontier.fromEntries
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  let setChainMeta = async chainsData =>
    switch await client->StorageClient.setChainMeta(chainsData->chainMeta) {
    | () => %raw(`undefined`)
    | exception exn => exn->throwConnectionLostOr(~otherwise=throw)
    }

  let pruneStaleCheckpoints = (~safeCheckpoints) =>
    client->StorageClient.pruneCheckpoints(safeCheckpoints->bounds)

  let pruneStaleEntityHistory = (~entityConfig: Internal.entityConfig, ~safeCheckpoints) =>
    client->StorageClient.pruneHistory(entityConfig.index, safeCheckpoints->bounds)

  let getRollbackTargetCheckpoint = async (~reorgChainId, ~lastKnownValidBlockNumber) =>
    (
      await client->StorageClient.rollbackTargetCheckpoint(reorgChainId, lastKnownValidBlockNumber)
    )->Nullable.toOption

  let getRollbackProgressDiff = async (~floors: RollbackFloors.t) =>
    (
      await client->StorageClient.rollbackProgressDiff(floors.checkpointBounds->bounds)
    )->Array.map(diff =>
      {
        "chain_id": diff.chainId->ChainId.normalizeOrThrow,
        "events_processed_diff": diff.eventsProcessed,
        "new_progress_block_number": diff.progressBlock,
      }
    )

  let getRollbackData = async (~entityConfig: Internal.entityConfig, ~floors: RollbackFloors.t) => {
    let {removed, restored} = await client->StorageClient.rollbackData(
      entityConfig.index,
      floors.checkpointBounds->bounds,
    )
    let removedIdRows = try client->StorageClient.read(removed) catch {
    | exn =>
      client->StorageClient.releaseResult(restored.handle, [])
      throw(exn)
    }
    let rollbackRows = client->StorageClient.read(restored)

    let chainIdSchema = rollbackChainIdSchema(entityConfig.table)
    let scopeOf = row =>
      switch chainIdSchema {
      | None => Internal.CrossChain
      | Some(schema) => Internal.Chain(row->S.parseOrThrow(schema))
      }
    (
      removedIdRows->Array.map((row): Persistence.rollbackRemoval => {
        entityId: row->S.parseOrThrow(rollbackRemovedIdSchema(entityConfig.table)),
        scope: scopeOf(row),
      }),
      rollbackRows
      ->(Utils.magic: array<dict<unknown>> => array<unknown>)
      ->S.parseOrThrow(entityConfig.table->Table.pgRowsSchema)
      ->(Utils.magic: array<unknown> => array<Internal.entity>),
    )
  }

  let stageRows = (~table, ~writers, items) =>
    client
    ->StorageClient.arena((~rows) => client->StorageClient.beginRows(~table, ~rows))
    ->stageRowsOrThrow(~writers, items)

  let stageChanges = ({entityConfig, scope, changes}: Persistence.updatedEntity, ~checkpoints) =>
    client
    ->StorageClient.arena((~rows) =>
      client->StorageClient.beginChanges(~entity=entityConfig.index, ~rows)
    )
    ->stageChangesOrThrow(
      ~writers=entityWriters->Array.getUnsafe(entityConfig.index),
      ~scope,
      ~changes,
      ~checkpoints,
    )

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

  let writeBatch = async (
    ~batch: Batch.t,
    ~rollback: option<Persistence.rollback>,
    ~checkpoints: WriteCheckpoints.t,
    ~config: Config.t,
    ~updatedEffectsCache: array<Persistence.updatedEffectCache>,
    ~updatedEntities: array<Persistence.updatedEntity>,
    ~registeredAddresses: array<AddressRows.registered>,
    ~deliveries: array<Persistence.delivery>,
    ~chainMetaData,
    ~onWrite,
  ) => {
    let (frontierChainIds, frontierCheckpointIds) = {
      let frontier = checkpoints->WriteCheckpoints.frontier
      let chainIds = frontier->Frontier.chainIds
      (chainIds, chainIds->Array.map(chainId => frontier->Frontier.get(chainId)))
    }

    // A log `event_id` can't hold is warned about when its batch is processed.
    let rawEvents = if config.enableRawEvents {
      batch.items
      ->RawEvent.eventItemsOnePerLog(~keep=RawEvent.logIndexFitsEventId)
      ->Array.map(item => config.ecosystem.toRawEvent(item->Internal.castUnsafeEventItem))
    } else {
      []
    }

    let handles = []
    let staged = handle => {
      handles->Array.push(handle)
      handle
    }
    let stagingStarted = Performance.now()
    let clickHouseStagingSeconds = ref(0.)
    let clickHouseOnlyStagingSeconds = ref(0.)
    let input: StorageClient.batch = try {
      rollback: ?(
        rollback->Option.map(({
          floors,
          rolledBackAddresses,
          progressedChains,
          cancelledAt,
        }): StorageClient.rollbackWrite => {
          bounds: floors.checkpointBounds->bounds,
          progress: progressedChains->Array.map(progress),
          removedAddresses: {
            chainIds: rolledBackAddresses->Array.map(key => key.chainId),
            addresses: rolledBackAddresses->Array.map(key => key.address),
            contractIds: rolledBackAddresses->Array.map(key => key.contractId),
          },
          diffCheckpoints: checkpoints->WriteCheckpoints.diff,
          at: cancelledAt,
        })
      ),
      progress: batch.progressedChainsById->Utils.Dict.mapValuesToArray(chainAfterBatch =>
        progress({
          chainId: chainAfterBatch.chainId,
          progressBlockNumber: chainAfterBatch.progressBlockNumber,
          progressBlockTime: chainAfterBatch.progressBlockTime,
          sourceBlockNumber: chainAfterBatch.sourceBlockNumber,
          totalEventsProcessed: chainAfterBatch.totalEventsProcessed,
        })
      ),
      rawEvents: ?(
        rawEvents->Utils.Array.notEmpty
          ? Some(
              try stageRows(
                ~table=RawEvents,
                ~writers=rawEventWriters,
                rawEvents->(Utils.magic: array<Internal.rawEvent> => array<dict<unknown>>),
              )->staged catch {
              | exn =>
                throw(
                  Persistence.StorageError({
                    message: `Failed to insert items into table "${InternalTable.RawEvents.table.tableName}"`,
                    reason: exn->Utils.prettifyExn,
                  }),
                )
              },
            )
          : None
      ),
      deliveries: ?(
        deliveries->Utils.Array.notEmpty
          ? Some(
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
                    "is_rollback_boundary": delivery.isRollbackBoundary->(
                      Utils.magic: bool => unknown
                    ),
                    "input": delivery.input->(Utils.magic: string => unknown),
                  }
                ),
              )->staged catch {
              | exn =>
                throw(
                  Persistence.StorageError({
                    message: `Failed to insert items into table "envio_deliveries"`,
                    reason: exn->Utils.prettifyExn,
                  }),
                )
              },
            )
          : None
      ),
      changes: updatedEntities->Array.filterMap(update =>
        switch update.changes {
        | [] => None
        | _ =>
          let started = Performance.now()
          let handle = try update->stageChanges(~checkpoints)->staged catch {
          | exn => throw(changesErrorOf(update.entityConfig, exn))
          }
          let seconds = started->Performance.secondsSince
          if update.entityConfig.storage.clickhouse {
            clickHouseStagingSeconds := clickHouseStagingSeconds.contents +. seconds
          }
          if !update.entityConfig.storage.postgres {
            clickHouseOnlyStagingSeconds := clickHouseOnlyStagingSeconds.contents +. seconds
          }
          Some(
            (
              {
                entity: update.entityConfig.index,
                chainId: ?(update.scope->Internal.chainScopeChainId),
                keepsHistory: update.shouldSaveHistory,
                changes: handle,
              }: StorageClient.changes
            ),
          )
        }
      ),
      chainMeta: chainMetaData->Option.mapOr([], chainMeta),
      registeredAddresses,
      frontier: {chainIds: frontierChainIds, checkpointIds: frontierCheckpointIds},
      // A checkpoint anchors the history its chain keeps, which the batch
      // decides chain by chain. The rollback diff's checkpoints go with the
      // rollback.
      checkpoints: {
        let {ids, chainIds, blockNumbers, blockHashes, eventsProcessed} =
          checkpoints->WriteCheckpoints.batch
        {
          ids,
          chainIds,
          blockNumbers,
          blockHashes,
          eventsProcessed,
          keepsHistory: chainIds->Array.map(chainId =>
            batch.history->HistoryPolicy.forChain(chainId)
          ),
        }
      },
      // Never rolled back, so written outside the batch's commit.
      effectCaches: updatedEffectsCache->Array.map(({
        table,
        itemSchema,
        items,
        shouldInitialize,
      }): StorageClient.effectCacheWrite => {
        table: table.tableName,
        create: shouldInitialize,
        rows: try stageRows(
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
      }),
    } catch {
    | exn =>
      client->StorageClient.discardStaged(handles)
      throw(exn)
    }
    // Each store is charged for staging what it writes: an entity both keep
    // is staged once for the two.
    let postgresStagingSeconds =
      stagingStarted->Performance.secondsSince -. clickHouseOnlyStagingSeconds.contents

    let {timings, unwritten, uncertain} = try await client->StorageClient.writeBatch(input) catch {
    | exn =>
      // Batches the addon never took, because it refused the call itself.
      client->StorageClient.discardStaged(handles)
      throw(exn->storageErrorOf)
    }
    switch (unwritten->Nullable.toOption, uncertain->Nullable.toOption) {
    | (Some(message), _) => throw(Persistence.ConnectionLost(message))
    | (_, Some(message)) => throw(Persistence.CommitUncertain(message))
    | (None, None) => ()
    }
    timings->Array.forEach(({store, seconds}) =>
      onWrite(
        ~storage=store->storeName,
        ~timeSeconds=seconds +.
        switch store {
        | Postgres => postgresStagingSeconds
        | ClickHouse => clickHouseStagingSeconds.contents
        },
      )
    )
  }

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
    ensureSchemaIndexes,
    finalizeBackfill,
    dumpEffectCache,
    reset,
    setChainMeta,
    readFrontier,
    pruneStaleCheckpoints,
    pruneStaleEntityHistory,
    getRollbackTargetCheckpoint,
    getRollbackProgressDiff,
    getRollbackData,
    writeBatch,
    registerEffects,
    readPendingDeliveries,
    countPendingDeliveries,
    recordDeliveryOutcomes,
    close,
  }
}

// The stores the environment names for the config's entities.
let optionsFromEnv = (
  ~config: Config.t,
  ~pgSchema=config.env.db.schema,
  ~maxConnections=?,
  ~port=?,
): StorageClient.options => {
  postgres: postgresOptions(
    ~db=config.env.db,
    ~pgSchema,
    ~hasura=config.env.hasura,
    ~maxConnections?,
    ~isolated=config.isolated,
    ~port?,
  ),
  clickhouse: ?(
    config.storage.clickhouse ? Some(ClickHouse.optionsOrThrow(config.env.clickHouse)) : None
  ),
}

let clientFromEnv = (
  ~config: Config.t,
  ~logger: Logger.t,
  ~pgSchema=?,
  ~maxConnections=?,
  ~port=?,
) =>
  StorageClient.make(
    optionsFromEnv(~config, ~pgSchema?, ~maxConnections?, ~port?),
    ~config=config.native,
    ~logger,
  )

let makeStorageFromEnv = (
  ~config: Config.t,
  ~logger,
  ~pgSchema=config.env.db.schema,
  ~cacheDir=?,
) => make(~client=clientFromEnv(~config, ~logger, ~pgSchema), ~cacheDir?)
