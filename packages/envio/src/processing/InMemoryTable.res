module Entity = {
  // What the running batch changed of an entity's rows within one scope. Rust keeps the
  // rows past the batch.
  type t = {
    entityConfig: Internal.entityConfig,
    scope: Internal.chainScope,
    // By row key. A Map, not a dict: the table takes a fresh id per write, which keeps an
    // object in dictionary mode, where inserting and `for in` cost several times a Map's.
    latestChangeById: Utils.Map.t<string, Change.t<Internal.entity>>,
    // Whether something wants every block's change of a row rather than the
    // batch's last: its history, a store of changes or the test indexer.
    keepsEveryChange: bool,
    // The ones before the latest, where every change is kept.
    prevEntityChanges: array<Change.t<Internal.entity>>,
  }

  let make = (~entityConfig: Internal.entityConfig, ~scope, ~keepsEveryChange): t => {
    entityConfig,
    scope,
    latestChangeById: Utils.Map.make(),
    keepsEveryChange,
    prevEntityChanges: [],
  }

  let latestChange = (inMemTable: t, entityKey) =>
    inMemTable.latestChangeById->Utils.Map.get(entityKey)

  let set = (inMemTable: t, change: Change.t<Internal.entity>) => {
    let entityKey = inMemTable.entityConfig.table.entityIdToKey(change->Change.getEntityId)
    if inMemTable.keepsEveryChange {
      switch inMemTable->latestChange(entityKey) {
      // A chain's blocks reach the table in order, and a block's handlers run together. So a
      // change of another block is an earlier one, kept for the history its block writes.
      | Some(prev) if !(prev->Change.isSameBlock(change)) =>
        inMemTable.prevEntityChanges->Array.push(prev)->ignore
      | Some(_) | None => ()
      }
    }
    inMemTable.latestChangeById->Utils.Map.set(entityKey, change)->ignore
  }

  let changes = (inMemTable: t) => {
    let changes = inMemTable.prevEntityChanges->Array.copy
    inMemTable.latestChangeById->Utils.Map.forEach((change, _) =>
      changes->Array.push(change)->ignore
    )
    changes
  }

  let mapChangeToEntity = (change: Change.t<Internal.entity>) =>
    switch change {
    | Set({entity}) => Some(entity)
    | Delete(_) => None
    }
}
