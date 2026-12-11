let config = TestConfig.default

// The store requires a storage even when the cycle never runs; reuse one.
// Lazy so importing the helper doesn't open a pg client for tests that never use
// it. Its schema is never created — a query through this storage means a test
// is wired wrong, and pointing it at a real schema would hide that.
let defaultStorageRef = ref(None)
let defaultStorage = (~config=config) =>
  switch defaultStorageRef.contents {
  | Some((memoizedConfig, storage)) if memoizedConfig === config => storage
  | _ =>
    let storage = Storage.makeStorageFromEnv(
      ~logger=Logger.makeInMemory(),
      ~config,
      ~pgSchema=TestPgSchema.make(),
    )
    defaultStorageRef := Some((config, storage))
    storage
  }

let setEntity = (
  hostState,
  ~entityConfig: Internal.entityConfig,
  ~scope=Internal.CrossChain,
  entity,
) => {
  let inMemTable = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
  let entity = entity->(Utils.magic: 'a => Internal.entity)
  inMemTable->InMemoryTable.Entity.set(
    ~committedCheckpointId=hostState->HostState.committedCheckpointIdFor(~scope),
    Set({
      entityId: (entity: Internal.entity).id->EntityId.unsafeOfString,
      checkpointId: 0n,
      entity,
    }),
  )
}

let make = (~config=config, ~storage=?, ~entities=[]) => {
  let logger = Logger.makeInMemory()
  let hostState = HostState.make(
    ~logger,
    ~config,
    ~indexer=Indexer.inMemory(
      ~config,
      ~chains=[],
      ~addresses={chainIds: [], addresses: [], contractIds: [], registrationBlocks: []},
    ),
    ~storage=switch storage {
    | Some(storage) => storage
    | None => defaultStorage(~config)
    },
    // No chains, for store-only tests that never run the loop.
    ~chains=[],
    // The cycle never runs here, so a write only means a test is wired wrong.
    ~onError=errHandler => errHandler->ErrorHandling.toExn->throw,
  )
  entities->Array.forEach(((entityConfig, items)) => {
    items->Array.forEach(entity => {
      hostState->setEntity(~entityConfig, entity)
    })
  })
  hostState
}
