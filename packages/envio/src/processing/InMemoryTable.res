module Entity = {
  type relatedEntityId = string
  // The matcher is specialized from the filter once at index creation and
  // reused for every entity write against this index.
  type index = {
    matcher: EntityFilter.matcher,
    ids: Utils.Set.t<relatedEntityId>,
  }

  // Indexes on one field that a single value can resolve (_eq, and _in under
  // each of its values) found by the field's value rather than by running
  // their matchers, so a write costs a lookup per indexed field instead of a
  // pass over every registered index. Several indexes can share a value: an
  // _in and an _eq naming it, or two _in filters overlapping on it.
  type eqBucket = {
    keyOf: unknown => unknown,
    byValue: Utils.Map.t<unknown, array<index>>,
    // Values a completed query has already loaded every row for. A later
    // filter naming only these is answered from the table instead of a
    // second round trip for rows that are already in it.
    loadedValues: Utils.Set.t<unknown>,
  }

  type t = {
    entityConfig: Internal.entityConfig,
    scope: Internal.chainScope,
    // The position, among the runs its batch kept, of the last one that
    // wrote each row: a run started before it that read the row is stale.
    keptAt: Utils.Map.t<string, int>,
    // The same for any row of the table, which a getWhere reads.
    mutable tableKeptAt: int,
    // Keys every id dict and Set below; see Table.table.
    entityIdToKey: EntityId.t => string,
    // The rows the batch came with, until a handler reads them by id: what is
    // left tells Rust which it needn't have brought.
    unread: Utils.Map.t<string, Change.t<Internal.entity>>,
    // The batch's rows: what it loaded and what its handlers set. Rust keeps
    // them past the batch. A Map, not a dict: the table takes a fresh id per
    // write, which keeps an object in dictionary mode, where inserting and
    // `for in` cost several times a Map's.
    latestEntityChangeById: Utils.Map.t<string, Change.t<Internal.entity>>,
    // Ids set in the batch, so staging reads its changes without scanning
    // every row the batch loaded.
    mutable unstagedIds: Utils.Set.t<string>,
    // Whether something wants every block's change of a row rather than the
    // batch's last: its history, a store of changes or the test indexer.
    keepsEveryChange: bool,
    // Earlier changes of unstaged ids, where every change is kept.
    mutable prevEntityChanges: array<Change.t<Internal.entity>>,
    // Every index an entity currently belongs to, so a write can drop it from
    // the ones it stopped matching without consulting the others.
    indexesByEntityId: Utils.Map.t<string, Utils.Set.t<index>>,
    // Keyed by EntityFilter.toString, for the rows loader to look up.
    mutable indexesByKey: dict<index>,
    mutable eqBucketsByField: dict<eqBucket>,
    // Ranges and composites, which no single field value can resolve.
    mutable scanIndexes: array<index>,
    // Lets a write skip index upkeep when no getWhere has built one, the common
    // case, without probing the index maps.
    mutable hasIndexes: bool,
  }

  let getEntityKeyUnsafe = (self: t, entity: Internal.entity): string =>
    switch (entity->(Utils.magic: Internal.entity => {"id": option<EntityId.t>}))["id"] {
    | Some(id) => self.entityIdToKey(id)
    | None => JsError.throwWithMessage("Property 'id' does not exist on expected entity object")
    }

  let addToIndex = (self: t, ~index: index, ~entityId) => {
    index.ids->Utils.Set.add(entityId)->ignore
    switch self.indexesByEntityId->Utils.Map.get(entityId) {
    | Some(indexes) => indexes->Utils.Set.add(index)->ignore
    | None => self.indexesByEntityId->Utils.Map.set(entityId, Utils.Set.fromArray([index]))->ignore
    }
  }

  let make = (~entityConfig: Internal.entityConfig, ~scope, ~keepsEveryChange): t => {
    entityConfig,
    scope,
    keptAt: Utils.Map.make(),
    tableKeptAt: -1,
    entityIdToKey: entityConfig.table.entityIdToKey,
    unread: Utils.Map.make(),
    latestEntityChangeById: Utils.Map.make(),
    unstagedIds: Utils.Set.make(),
    keepsEveryChange,
    prevEntityChanges: [],
    indexesByEntityId: Utils.Map.make(),
    indexesByKey: Dict.make(),
    eqBucketsByField: Dict.make(),
    scanIndexes: [],
    hasIndexes: false,
  }

  // The changes the batch made, for the batch that ends now.
  let takeUnstagedChanges = (self: t): array<Change.t<Internal.entity>> => {
    let changes = self.prevEntityChanges
    self.prevEntityChanges = []
    self.unstagedIds->Utils.Set.forEach(id =>
      switch self.latestEntityChangeById->Utils.Map.get(id) {
      | Some(change) => changes->Array.push(change)
      | None => ()
      }
    )
    self.unstagedIds = Utils.Set.make()
    changes
  }

  let updateIndexes = (self: t, ~entityId: string, ~entity: Internal.entity) =>
    if self.hasIndexes {
      switch self.indexesByEntityId->Utils.Map.get(entityId) {
      | None => ()
      | Some(indexes) =>
        indexes->Utils.Set.forEach(index =>
          if !index.matcher(entity) {
            index.ids->Utils.Set.delete(entityId)->ignore
            indexes->Utils.Set.delete(index)->ignore
          }
        )
      }

      self.eqBucketsByField->Utils.Dict.forEachWithKey((bucket, fieldName) => {
        let fieldValue = entity->EntityFilter.getField(fieldName)

        // A nullish column matches no equality index, and the key projections
        // would throw on it.
        if !(fieldValue->EntityFilter.nullish) {
          switch bucket.byValue->Utils.Map.get(bucket.keyOf(fieldValue)) {
          | Some(indexes) => indexes->Array.forEach(index => self->addToIndex(~index, ~entityId))
          | None => ()
          }
        }
      })

      self.scanIndexes->Array.forEach(index =>
        if index.matcher(entity) {
          self->addToIndex(~index, ~entityId)
        }
      )
    }

  let deleteEntityFromIndexes = (self: t, ~entityId: string) =>
    switch self.indexesByEntityId->Utils.Map.get(entityId) {
    | None => ()
    | Some(indexes) =>
      indexes->Utils.Set.forEach(index => index.ids->Utils.Set.delete(entityId)->ignore)
      self.indexesByEntityId->Utils.Map.delete(entityId)->ignore
    }

  let storeLatest = (inMemTable: t, ~entityKey, change: Change.t<Internal.entity>) => {
    switch change {
    | Set({entity}) => inMemTable->updateIndexes(~entityId=entityKey, ~entity)
    | Delete(_) => inMemTable->deleteEntityFromIndexes(~entityId=entityKey)
    }
    inMemTable.latestEntityChangeById->Utils.Map.set(entityKey, change)->ignore
  }

  let set = (inMemTable: t, change: Change.t<Internal.entity>) => {
    let entityKey = inMemTable.entityIdToKey(change->Change.getEntityId)
    switch inMemTable.keepsEveryChange
      ? inMemTable.latestEntityChangeById->Utils.Map.get(entityKey)
      : None {
    | Some(prev) =>
      // The table keeps one latest change per entity, the entity's current
      // state because a chain's blocks reach it in order: the processing loop
      // runs them in order. A block's handlers run together, so a change of
      // another block is an earlier one, kept for the history its block
      // writes.
      if inMemTable.unstagedIds->Utils.Set.has(entityKey) && !(prev->Change.isSameBlock(change)) {
        inMemTable.prevEntityChanges->Array.push(prev)
      }
    | None => ()
    }
    inMemTable->storeLatest(~entityKey, change)
    inMemTable.unstagedIds->Utils.Set.add(entityKey)->ignore
  }

  // A row read is no change of the batch's, so it is neither history nor dirty.
  let loadedChange = (~entityId, ~entity: option<Internal.entity>): Change.t<Internal.entity> => {
    let chainId = Change.noChainId
    switch entity {
    | Some(entity) => Set({entityId, entity, chainId, block: LoadedFromDb})
    | None => Delete({entityId, chainId, block: LoadedFromDb})
    }
  }

  // Seeds an entity a read returned, unless the table already has it.
  let initValue = (inMemTable: t, ~entityId: EntityId.t, ~entity: option<Internal.entity>) => {
    let entityKey = inMemTable.entityIdToKey(entityId)
    if !(inMemTable.latestEntityChangeById->Utils.Map.has(entityKey)) {
      inMemTable->storeLatest(~entityKey, loadedChange(~entityId, ~entity))
    }
  }

  // Seeds an entity the batch came with, before any run.
  let bring = (inMemTable: t, ~entityId: EntityId.t, ~entity: option<Internal.entity>) =>
    inMemTable.unread
    ->Utils.Map.set(inMemTable.entityIdToKey(entityId), loadedChange(~entityId, ~entity))
    ->ignore

  // The row as the batch has it. None when it has neither the row nor that
  // there is none.
  let latestChange = (inMemTable: t, entityKey) =>
    switch inMemTable.latestEntityChangeById->Utils.Map.get(entityKey) {
    | Some(_) as change => change
    | None =>
      switch inMemTable.unread->Utils.Map.get(entityKey) {
      | Some(change) as brought =>
        inMemTable.unread->Utils.Map.delete(entityKey)->ignore
        inMemTable->storeLatest(~entityKey, change)
        brought
      | None => None
      }
    }

  let mapChangeToEntity = (change: Change.t<Internal.entity>) =>
    switch change {
    | Set({entity}) => Some(entity)
    | Delete(_) => None
    }

  let hasIndex = (inMemTable: t) =>
    (filterKey: string) =>
      inMemTable.indexesByKey->Utils.Dict.dangerouslyGetNonOption(filterKey) !== None

  let getUnsafeOnIndex = (inMemTable: t) =>
    (filterKey: string) => {
      switch inMemTable.indexesByKey->Utils.Dict.dangerouslyGetNonOption(filterKey) {
      | None =>
        JsError.throwWithMessage(`Unexpected error. Must have an index for the filter ${filterKey}`)
      | Some({ids}) =>
        ids
        ->Utils.Set.toArray
        ->Array.filterMap(entityId =>
          switch inMemTable.latestEntityChangeById->Utils.Map.get(entityId) {
          | Some(change) => change->mapChangeToEntity
          | None => None
          }
        )
      }
    }

  let getOrCreateEqBucket = (inMemTable: t, ~table: Table.table, ~fieldName) =>
    switch inMemTable.eqBucketsByField->Utils.Dict.dangerouslyGetNonOption(fieldName) {
    | Some(bucket) => bucket
    | None =>
      let bucket = {
        keyOf: EntityFilter.makeValueKey(~table, ~fieldName),
        byValue: Utils.Map.make(),
        loadedValues: Utils.Set.make(),
      }
      inMemTable.eqBucketsByField->Dict.set(fieldName, bucket)
      bucket
    }

  // The values a filter constrains a single field to exactly, which is what a
  // bucket and the loaded set are keyed by. Everything else (ranges, several
  // fields, several operators) has no such list.
  let singleFieldValues = (filter: EntityFilter.t) =>
    switch filter->EntityFilter.asSingleOperator {
    | Some((fieldName, "_eq", fieldValue)) => Some((fieldName, [fieldValue]))
    | Some((fieldName, "_in", fieldValue)) => Some((fieldName, fieldValue->EntityFilter.asArray))
    | Some(_) | None => None
    }

  let addEmptyIndex = (inMemTable: t, ~filter: EntityFilter.t, ~table: Table.table) => {
    let filterKey = filter->EntityFilter.toString(~table)
    switch inMemTable.indexesByKey->Utils.Dict.dangerouslyGetNonOption(filterKey) {
    | Some(_) => () //Should not happen, this means the index already exists
    | None =>
      let index = {matcher: filter->EntityFilter.makeMatcher(~table), ids: Utils.Set.make()}
      inMemTable.indexesByKey->Dict.set(filterKey, index)
      inMemTable.hasIndexes = true

      switch filter->singleFieldValues {
      | Some((fieldName, fieldValues)) =>
        let bucket = inMemTable->getOrCreateEqBucket(~table, ~fieldName)
        fieldValues->Array.forEach(fieldValue => {
          let valueKey = bucket.keyOf(fieldValue)
          switch bucket.byValue->Utils.Map.get(valueKey) {
          | Some(indexes) => indexes->Array.push(index)->ignore
          | None => bucket.byValue->Utils.Map.set(valueKey, [index])->ignore
          }
        })
      | None => inMemTable.scanIndexes->Array.push(index)->ignore
      }

      inMemTable.latestEntityChangeById->Utils.Map.forEach((change, _) => {
        switch change->mapChangeToEntity {
        | Some(entity) =>
          if index.matcher(entity) {
            inMemTable->addToIndex(~index, ~entityId=inMemTable->getEntityKeyUnsafe(entity))
          }
        | None => ()
        }
      })
    }
  }

  // For a filter whose rows never came: it is to be read, not answered from
  // an index that holds none of them.
  let dropIndex = (inMemTable: t, ~filterKey) =>
    inMemTable.indexesByKey->Utils.Dict.deleteInPlace(filterKey)

  // Called once a query's rows are in the table, so every row the filter's
  // values could match is now in memory.
  let recordLoadedValues = (inMemTable: t, ~filter: EntityFilter.t, ~table: Table.table) =>
    switch filter->singleFieldValues {
    | Some((fieldName, fieldValues)) =>
      let bucket = inMemTable->getOrCreateEqBucket(~table, ~fieldName)
      fieldValues->Array.forEach(fieldValue =>
        bucket.loadedValues->Utils.Set.add(bucket.keyOf(fieldValue))->ignore
      )
    | None => ()
    }

  let isFullyLoaded = (inMemTable: t, ~filter: EntityFilter.t) =>
    switch filter->singleFieldValues {
    | Some((fieldName, fieldValues)) =>
      switch inMemTable.eqBucketsByField->Utils.Dict.dangerouslyGetNonOption(fieldName) {
      | Some(bucket) =>
        fieldValues->Array.every(fieldValue =>
          bucket.loadedValues->Utils.Set.has(bucket.keyOf(fieldValue))
        )
      | None => false
      }
    | None => false
    }

  // Builds the index for a filter whose every value an earlier query already
  // loaded, so the call is served from the table instead of going to storage.
  let tryIndexFromLoadedValues = (inMemTable: t, ~filter: EntityFilter.t, ~table: Table.table) =>
    if inMemTable->isFullyLoaded(~filter) {
      inMemTable->addEmptyIndex(~filter, ~table)
    }
}
