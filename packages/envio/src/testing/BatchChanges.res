// What the events of a batch left of each row, every block's change of it.

// The rows of an entity within one chain scope.
type rows = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  // The last of each row, by its key.
  latest: Map.t<string, Change.t<Internal.entity>>,
  // Those of blocks before.
  previous: array<Change.t<Internal.entity>>,
}

type t = {mutable byTable: Map.t<string, rows>}

let make = () => {byTable: Map.make()}

let record = (self: t, {entityConfig, scope, key, change}: HostState.storedRow) => {
  let {latest, previous} =
    self.byTable->Utils.Map.getOrAdd(
      `${entityConfig.name}.${scope->Internal.chainScopeToString}`,
      () => {entityConfig, scope, latest: Map.make(), previous: []},
    )
  switch latest->Map.get(key) {
  // A chain's events come in order, those of a block together.
  | Some(before) if !(before->Change.isSameBlock(change)) => previous->Array.push(before)
  | Some(_) | None => ()
  }
  latest->Map.set(key, change)
}

// The changes of an entity within one chain scope, each with its block.
type changedRows = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  changes: array<Change.t<Internal.entity>>,
}

// Those of the batch. The next starts with none.
let take = (self: t) => {
  let {byTable} = self
  self.byTable = Map.make()
  byTable
  ->Map.values
  ->Array.fromIterator
  ->Array.map(({entityConfig, scope, latest, previous}) => {
    entityConfig,
    scope,
    changes: previous->Array.concat(latest->Map.values->Array.fromIterator),
  })
}
