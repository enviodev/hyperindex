let config = TestConfig.default

// The store requires a storage even when the cycle never runs; reuse one.
// Lazy so importing the helper doesn't open a pg client for tests that never use
// it. Its schema is never created: a query through this storage means a test
// is wired wrong, and pointing it at a real schema would hide that.
let defaultStorageRef = ref(None)
let defaultStorage = (~config=config) =>
  switch defaultStorageRef.contents {
  | Some((memoizedConfig, storage)) if memoizedConfig === config => storage
  | _ =>
    let storage = Storage.make(
      ~client=IndexerForTests.makeClient(
        ~logger=Logger.makeInMemory(),
        ~config,
        ~overrides={pgSchema: TestPgSchema.make()},
      ),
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
  let entityId = (entity: Internal.entity).id->EntityId.unsafeOfString
  inMemTable->InMemoryTable.Entity.set(
    entityId->inMemTable.entityConfig.table.entityIdToKey,
    Set({
      entityId,
      chainId: ChainId.fromInt(0),
      block: Block(0),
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
    ~registrations=Core.makeRegistry(config.native)->Core.compileRegistrations([]),
    ~chains=[],
    ~readsIsPreload=false,
    // The cycle never runs here, so a write only means a test is wired wrong.
    ~onError=errHandler => errHandler->ErrorHandling.toExn->throw,
    ~onExit=() => (),
  )
  // A run's writes record their checkpoints on the started indexer.
  hostState->HostState.startRuntime
  entities->Array.forEach(((entityConfig, items)) => {
    items->Array.forEach(entity => {
      hostState->setEntity(~entityConfig, entity)
    })
  })
  hostState
}
