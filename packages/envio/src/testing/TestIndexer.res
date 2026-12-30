// Internal type used for block range validation and state management
type chainConfig = {
  startBlock: int,
  endBlock: option<int>,
}

type processResult = {changes: array<unknown>}

type t<'processConfig> = {process: 'processConfig => promise<processResult>}

type entityChange = {
  sets: array<unknown>,
  deleted: array<EntityId.t>,
}

type testIndexerState = {
  mutable processInProgress: bool,
  progressBlockByChain: dict<int>,
  // Store decoded entities (not JSON) for proper comparison operations
  entities: dict<dict<Internal.entity>>,
  entityConfigs: dict<Internal.entityConfig>,
  addresses: AddressRows.Table.t,
  contractMapping: ContractMapping.t,
  mutable processChanges: array<unknown>,
  // chain and block -> effect name -> the calls its handlers made, in call
  // order, until the checkpoint is written.
  mutable effectCallsByCheckpoint: dict<dict<array<HostState.effectCall>>>,
  // What each batch staged, applied to `entities` once its write commits.
  mutable stagedBatches: array<(Batch.t, array<BatchChanges.changedRows>)>,
  // Addresses storage committed for a batch whose commit JavaScript hasn't
  // applied yet: a later write can land before the earlier one's
  // `Committed` is handled.
  mutable unappliedAddresses: array<AddressRows.row>,
}

module Testing = {
  // Envio's own tests of how handlers run have them run as in an indexer.
  let abortsRuns = ref(false)
}

let checkpointKey = (~chainId, ~blockNumber) =>
  `${chainId->ChainId.toString}:${blockNumber->Int.toString}`

@val @scope("Object") external hasOwn: (dict<'a>, string) => bool = "hasOwn"

let recordEffectCall = (state: testIndexerState): HostState.effectCallRecorder =>
  (~effectName, ~chainId, ~blockNumber, call) => {
    let callsByEffectName =
      state.effectCallsByCheckpoint->Utils.Dict.getOrInsertEmptyDict(
        checkpointKey(~chainId, ~blockNumber),
      )

    // An own-key check: an effect may be named `constructor` or `toString`,
    // which a plain lookup finds on Object.prototype.
    if callsByEffectName->hasOwn(effectName) {
      callsByEffectName->Dict.getUnsafe(effectName)->Array.push(call)
    } else {
      callsByEffectName->Dict.set(effectName, [call])
    }
  }

let renderRows = (rows: array<AddressRows.row>, ~config: Config.t) =>
  rows->AddressRows.render(
    ~ecosystem=(config.ecosystem.name :> string),
    ~shouldChecksum=!config.lowercaseAddresses,
  )

// Rows of a per-chain entity are keyed per (chain, id): the same id exists
// independently on every chain.
let rowKey = (~table: Table.table, ~scope: Internal.chainScope, ~entityId: EntityId.t) => {
  let entityKey = table.entityIdToKey(entityId)
  switch scope {
  | CrossChain => entityKey
  | Chain(chainId) => `${chainId->ChainId.toString}|${entityKey}`
  }
}

let readChainId = (entity: Internal.entity, ~field: Table.field): option<ChainId.t> =>
  entity
  ->(Utils.magic: Internal.entity => dict<ChainId.t>)
  ->Utils.Dict.dangerouslyGetNonOption(field.fieldName)

let handleWriteBatch = (
  state: testIndexerState,
  ~config: Config.t,
  ~changedRows: array<BatchChanges.changedRows>,
  ~registeredRows as rows: array<AddressRows.row>,
  ~checkpointChainIds: array<ChainId.t>,
  ~checkpointBlockNumbers: array<int>,
  ~checkpointEventsProcessed: array<int>,
): unit => {
  // Group entity changes by the checkpoint of their block
  // chain and block -> entityName -> entityChange
  let changesByCheckpoint: dict<dict<entityChange>> = Dict.make()

  // chain and block -> the addresses that checkpoint registered, rendered for
  // the change log. Rendering is the Rust codec's job, so the rows keep their
  // keys right up to here.
  let addressesByCheckpoint: dict<array<{"address": Address.t, "contract": string}>> = Dict.make()
  let rendered = rows->renderRows(~config)
  rows->Array.forEachWithIndex((row, idx) => {
    state.addresses->AddressRows.Table.insert(row)
    addressesByCheckpoint->Utils.Dict.push(
      checkpointKey(~chainId=row.chainId, ~blockNumber=row.registrationBlock),
      {
        "address": rendered->Array.getUnsafe(idx),
        "contract": state.contractMapping->ContractMapping.nameOfOrThrow(row.contractId),
      },
    )
  })

  changedRows->Array.forEach(({entityConfig, scope, changes}: BatchChanges.changedRows) => {
    let entityName = entityConfig.name
    // The scope is what makes a per-chain row identifiable, so it's stamped
    // onto the stored entity the same way the Postgres write path does.
    let chainIdField = entityConfig.table->Table.getChainIdField
    let entityDict = switch state.entities->Dict.get(entityName) {
    | Some(dict) => dict
    | None =>
      let dict = Dict.make()
      state.entities->Dict.set(entityName, dict)
      dict
    }

    let entityChangeFor = (change: Change.t<Internal.entity>) => {
      let key = switch change->Change.getBlock {
      | Block(blockNumber) => checkpointKey(~chainId=change->Change.getChainId, ~blockNumber)
      // The test indexer never rolls back, and a row read from storage is
      // never written back.
      | RollbackDiff | LoadedFromDb =>
        JsError.throwWithMessage("Internal error: the test indexer wrote a change of no block.")
      }
      let entityChanges = switch changesByCheckpoint->Dict.get(key) {
      | Some(changes) => changes
      | None =>
        let changes = Dict.make()
        changesByCheckpoint->Dict.set(key, changes)
        changes
      }
      switch entityChanges->Dict.get(entityName) {
      | Some(change) => change
      | None =>
        let change = {sets: [], deleted: []}
        entityChanges->Dict.set(entityName, change)
        change
      }
    }

    let processChange = (change: Change.t<Internal.entity>) => {
      switch change {
      | Set({entityId, entity}) =>
        // The store keeps decoded entities so load comparisons (bigint /
        // BigDecimal) work on real values.
        let storedEntity = switch (chainIdField, scope->Internal.chainScopeChainId) {
        | (Some(field), Some(chainId)) =>
          entity->Internal.stampChainId(~fieldName=field.fieldName, ~chainId)
        | _ => entity
        }
        entityDict->Dict.set(rowKey(~table=entityConfig.table, ~scope, ~entityId), storedEntity)
        // The change already carries the checkpoint's chainId, so the entity
        // inside it stays unstamped.
        entityChangeFor(change).sets
        ->Array.push(entity->(Utils.magic: Internal.entity => unknown))
        ->ignore
      | Delete({entityId}) =>
        Dict.delete(entityDict->Obj.magic, rowKey(~table=entityConfig.table, ~scope, ~entityId))
        entityChangeFor(change).deleted->Array.push(entityId)->ignore
      }
    }

    // Every change carries its own block and each (id, block) appears at most
    // once in the batch, so record them all into their buckets.
    changes->Array.forEach(processChange)
  })

  // Build combined checkpoint + entity changes objects
  for i in 0 to checkpointChainIds->Array.length - 1 {
    let change: dict<unknown> = Dict.make()

    // Update progress tracking from checkpoint data
    state.progressBlockByChain->Dict.set(
      checkpointChainIds->Array.getUnsafe(i)->ChainId.toString,
      checkpointBlockNumbers->Array.getUnsafe(i),
    )

    // Add checkpoint metadata
    change->Dict.set(
      "block",
      checkpointBlockNumbers->Array.getUnsafe(i)->(Utils.magic: int => unknown),
    )
    change->Dict.set(
      "chainId",
      checkpointChainIds->Array.getUnsafe(i)->(Utils.magic: ChainId.t => unknown),
    )
    change->Dict.set(
      "eventsProcessed",
      checkpointEventsProcessed->Array.getUnsafe(i)->(Utils.magic: int => unknown),
    )

    // Add entity changes for this checkpoint
    let key = checkpointKey(
      ~chainId=checkpointChainIds->Array.getUnsafe(i),
      ~blockNumber=checkpointBlockNumbers->Array.getUnsafe(i),
    )
    switch addressesByCheckpoint->Utils.Dict.dangerouslyGetNonOption(key) {
    | Some(rendered) =>
      let addressesObj: dict<unknown> = Dict.make()
      addressesObj->Dict.set(
        "sets",
        rendered->(Utils.magic: array<{"address": Address.t, "contract": string}> => unknown),
      )
      change->Dict.set("addresses", addressesObj->(Utils.magic: dict<unknown> => unknown))
    | None => ()
    }
    switch changesByCheckpoint->Dict.get(key) {
    | Some(entityChanges) =>
      entityChanges
      ->Dict.toArray
      ->Array.forEach(((entityName, {sets, deleted})) => {
        let entityObj: dict<unknown> = Dict.make()
        if sets->Array.length > 0 {
          entityObj->Dict.set("sets", sets->(Utils.magic: array<unknown> => unknown))
        }
        if deleted->Array.length > 0 {
          entityObj->Dict.set("deleted", deleted->(Utils.magic: array<EntityId.t> => unknown))
        }
        // Match the capitalized entity accessor the generated change types expose.
        change->Dict.set(
          entityName->Utils.String.capitalize,
          entityObj->(Utils.magic: dict<unknown> => unknown),
        )
      })
    | None => ()
    }
    switch state.effectCallsByCheckpoint->Utils.Dict.dangerouslyGetNonOption(key) {
    | Some(callsByEffectName) =>
      state.effectCallsByCheckpoint->Utils.Dict.deleteInPlace(key)
      change->Dict.set(
        "effectCalls",
        callsByEffectName->(Utils.magic: dict<array<HostState.effectCall>> => unknown),
      )
    | None => ()
    }

    state.processChanges
    ->Array.push(change->(Utils.magic: dict<unknown> => unknown))
    ->ignore
  }
}

// Hands a run every entity the test indexer holds, each in its chain's scope.
let seedEntities = (state: testIndexerState, ~indexer: Indexer.t) =>
  state.entityConfigs->Dict.forEach((entityConfig: Internal.entityConfig) => {
    let entityDict = state.entities->Dict.get(entityConfig.name)->Option.getOr(Dict.make())
    let byScope = Dict.make()
    entityDict
    ->Dict.valuesToArray
    ->Array.forEach(entity => {
      let scope = switch entityConfig.table->Table.getChainIdField {
      | Some(field) =>
        switch entity->readChainId(~field) {
        | Some(chainId) => Internal.Chain(chainId)
        | None =>
          JsError.throwWithMessage(
            `Internal error: the per-chain entity "${entityConfig.name}" with id "${entity.id}" is stored with no chain.`,
          )
        }
      | None => CrossChain
      }
      let scopeKey = switch scope {
      | CrossChain => ""
      | Chain(chainId) => chainId->ChainId.toString
      }
      switch byScope->Dict.get(scopeKey) {
      | Some((_, entities)) => entities->Array.push(entity)->ignore
      | None => byScope->Dict.set(scopeKey, (scope, [entity]))
      }
    })
    byScope->Dict.forEach(((scope, entities)) =>
      try indexer->Storage.seedEntitiesOrThrow(~entityConfig, ~scope, ~entities) catch {
      | exn =>
        // Which one is refused isn't told, so each is tried alone.
        entities->Array.forEach(
          entity =>
            try indexer->Storage.seedEntitiesOrThrow(
              ~entityConfig,
              ~scope,
              ~entities=[entity],
            ) catch {
            | exn =>
              JsError.throwWithMessage(
                `indexer.${entityConfig.name}.set() was given the entity "${entity.id}", which can't be stored: ${exn
                  ->Utils.prettifyExn
                  ->Utils.exnMessage
                  ->Option.getOr(
                    "unknown reason",
                  )} Set every field schema.graphql requires, each to a value of its type.`,
              )
            },
        )
        throw(exn)
      }
    )
  })

// Applies the batches the write left committed, with the addresses they
// registered.
let applyCommitted = (state: testIndexerState, ~config, ~indexer: Indexer.t, ~frontier) => {
  let isCommitted = (batch: Batch.t) =>
    batch.checkpointIds->Array.everyWithIndex((checkpointId, index) =>
      frontier
      ->Frontier.find(batch.checkpointChainIds->Array.getUnsafe(index))
      ->Option.mapOr(false, committed => checkpointId <= committed)
    )
  let (committed, staged) = state.stagedBatches->Array.reduce(([], []), (
    (committed, staged),
    (batch, updated),
  ) =>
    if staged->Utils.Array.isEmpty && batch->isCommitted {
      committed->Array.push((batch, updated))
      (committed, staged)
    } else {
      staged->Array.push((batch, updated))
      (committed, staged)
    }
  )
  state.stagedBatches = staged
  let lastAppliedBlockByChain = Dict.make()
  committed->Array.forEach(((batch, _)) =>
    batch.checkpointChainIds->Array.forEachWithIndex((chainId, index) =>
      lastAppliedBlockByChain->ChainId.Dict.set(
        chainId,
        batch.checkpointBlockNumbers->Array.getUnsafe(index),
      )
    )
  )
  let isApplied = (row: AddressRows.row) =>
    switch lastAppliedBlockByChain->ChainId.Dict.dangerouslyGetNonOption(row.chainId) {
    | Some(lastBlock) => row.registrationBlock <= lastBlock
    | None => false
    }
  let rows = state.unappliedAddresses->Array.concat(indexer->Indexer.takeCommittedAddresses)
  state.unappliedAddresses = rows->Array.filter(row => !isApplied(row))
  state->handleWriteBatch(
    ~config,
    ~changedRows=committed->Array.flatMap(((_, changedRows)) => changedRows),
    ~registeredRows=rows->Array.filter(isApplied),
    ~checkpointChainIds=committed->Array.flatMap(((batch, _)) => batch.checkpointChainIds),
    ~checkpointBlockNumbers=committed->Array.flatMap(((batch, _)) => batch.checkpointBlockNumbers),
    ~checkpointEventsProcessed=committed->Array.flatMap(((batch, _)) =>
      batch.checkpointEventsProcessed
    ),
  )
}

// Where the run's chain starts, with every address the test indexer holds.
let makeIndexer = (
  ~config: Config.t,
  ~chainId as chainIdStr,
  ~processChainConfig: chainConfig,
  ~addresses: array<AddressRows.row>,
) => {
  let chainId = chainIdStr->ChainId.normalizeOrThrow
  if !(config.chainMap->ChainMap.has(chainId)) {
    JsError.throwWithMessage(`Chain ${chainIdStr} is not configured in config.yaml`)
  }
  // The pinned startBlock resumes the chain rather than moving its start, so
  // contract start blocks and onBlock intervals stay what config.yaml says.
  // https://github.com/enviodev/hyperindex/issues/1656
  let chain: Runtime.chainProgress = {
    id: chainId,
    startBlock: config.chainMap->ChainMap.get(chainId)->Config.startBlockOrZero,
    // None, with no `simulate` items: the run stops after the first block
    // with events, one event at a time.
    endBlock: processChainConfig.endBlock,
    sourceBlockNumber: processChainConfig.endBlock->Option.getOr(0),
    maxReorgDepth: 0, // No reorg support in test indexer
    progressBlockNumber: processChainConfig.startBlock - 1,
    progressBlockTime: None,
    numEventsProcessed: 0.,
    firstEventBlockNumber: None,
    readyAt: None,
    checkpointId: 0n,
  }
  Indexer.inMemory(
    ~config,
    ~chains=[chain],
    ~addresses={
      chainIds: addresses->Array.map(row => row.chainId),
      addresses: addresses->Array.map(row => row.address),
      contractIds: addresses->Array.map(row => row.contractId),
      registrationBlocks: addresses->Array.map(row => row.registrationBlock),
    },
  )
}

type rawChainConfig = {
  startBlock: option<int>,
  endBlock: option<int>,
  simulate: option<array<JSON.t>>,
}

let rawChainConfigSchema = S.schema(s => {
  startBlock: s.matches(S.option(S.int)),
  endBlock: s.matches(S.option(S.int)),
  simulate: s.matches(S.option(S.array(S.json(~validate=false)))),
})

let processConfigSchema = S.schema(s =>
  {
    "chains": s.matches(S.dict(rawChainConfigSchema)),
  }
)

// Parse and validate block range from raw processConfig for a single chain.
// Resolves optional startBlock/endBlock with defaults and validates the range.
let parseBlockRange = (
  ~chainIdStr: string,
  ~config: Config.t,
  ~rawChainConfig: rawChainConfig,
  ~progressBlock: option<int>,
): chainConfig => {
  let chain = try chainIdStr->ChainId.normalizeOrThrow catch {
  | _ => JsError.throwWithMessage(`Invalid chain ID "${chainIdStr}": expected a numeric chain ID`)
  }
  if !(config.chainMap->ChainMap.has(chain)) {
    JsError.throwWithMessage(`Chain ${chainIdStr} is not configured in config.yaml`)
  }
  let configChain = config.chainMap->ChainMap.get(chain)
  let configStartBlock = configChain->Config.startBlockOrZero

  let startBlock = switch rawChainConfig.startBlock {
  | Some(sb) => sb
  | None =>
    switch progressBlock {
    | Some(prevEndBlock) => prevEndBlock + 1
    | None => configStartBlock
    }
  }

  // With none, a simulate run ends at its items' highest block, which Rust
  // reads; any other run stops after the first block with events.
  let endBlock = rawChainConfig.endBlock

  if startBlock < configStartBlock {
    JsError.throwWithMessage(
      `Invalid block range for chain ${chainIdStr}: startBlock (${startBlock->Int.toString}) is less than config.startBlock (${configStartBlock->Int.toString}). ` ++
      `Either use startBlock >= ${configStartBlock->Int.toString} or create a new test indexer with createTestIndexer().`,
    )
  }

  switch (endBlock, configChain.endBlock) {
  | (Some(eb), Some(configEndBlock)) if eb > configEndBlock =>
    JsError.throwWithMessage(
      `Invalid block range for chain ${chainIdStr}: endBlock (${eb->Int.toString}) exceeds config.endBlock (${configEndBlock->Int.toString}). ` ++
      `Either use endBlock <= ${configEndBlock->Int.toString} or create a new test indexer with createTestIndexer().`,
    )
  | _ => ()
  }

  switch progressBlock {
  | Some(prevEndBlock) if startBlock <= prevEndBlock =>
    JsError.throwWithMessage(
      `Invalid block range for chain ${chainIdStr}: startBlock (${startBlock->Int.toString}) must be greater than previously processed endBlock (${prevEndBlock->Int.toString}). ` ++
      `Either use startBlock > ${prevEndBlock->Int.toString} or create a new test indexer with createTestIndexer().`,
    )
  | _ => ()
  }

  {startBlock, endBlock}
}

// The store owns its entities. Copy on the boundary with user code, both when
// handing one out (get/getAll/getOrThrow) and when taking one in (set), so a
// user mutating a returned entity, or an object they passed to `set`, can't
// corrupt the in-memory store. The copy is shallow (one level deep):
// scalar fields (string/bigint/BigDecimal) are immutable, but array-valued
// fields still share the backing array, so in-place mutation of those leaks.
let copyEntity = (entity: Internal.entity): Internal.entity =>
  entity
  ->(Utils.magic: Internal.entity => dict<unknown>)
  ->Utils.Dict.shallowCopy
  ->(Utils.magic: dict<unknown> => Internal.entity)

// Entity operations for direct manipulation outside of handlers. Unlike a
// handler, which always runs on a known chain, these are chain-agnostic, so a
// per-chain entity is looked up across every chain and an id present on more
// than one is an error rather than an arbitrary pick.
let getEntityFromState = (
  ~state: testIndexerState,
  ~entityConfig: Internal.entityConfig,
  ~entityId: string,
  ~methodName: string,
): option<Internal.entity> => {
  if state.processInProgress {
    JsError.throwWithMessage(
      `Cannot call ${entityConfig.name}.${methodName}() while indexer.process() is running. ` ++ "Wait for process() to complete before accessing entities directly.",
    )
  }
  let entityDict = state.entities->Dict.get(entityConfig.name)->Option.getOr(Dict.make())
  let {entityIdToKey} = entityConfig.table
  let key = entityIdToKey(entityId->EntityId.unsafeOfString)
  switch entityConfig.table->Table.getChainIdField {
  | None => entityDict->Dict.get(key)->Option.map(copyEntity)
  | Some(field) =>
    let matches =
      entityDict
      ->Dict.valuesToArray
      ->Array.filter(entity => entityIdToKey(entity.id->EntityId.unsafeOfString) === key)
    switch matches {
    | [] => None
    | [entity] => Some(copyEntity(entity))
    | _ =>
      let chains =
        matches
        ->Array.map(entity =>
          entity->readChainId(~field)->Option.mapOr("unknown", ChainId.toString)
        )
        ->Array.join(", ")
      JsError.throwWithMessage(
        `Entity \`${entityConfig.name}\` with id \`${entityId}\` exists on multiple chains (${chains}). Use getWhere({${field.fieldName}: {_eq: ...}}) to pick one.`,
      )
    }
  }
}

let makeEntityGet = (~state: testIndexerState, ~entityConfig: Internal.entityConfig): (
  string => promise<option<Internal.entity>>
) => {
  async entityId => {
    getEntityFromState(~state, ~entityConfig, ~entityId, ~methodName="get")
  }
}

let makeEntityGetOrThrow = (~state: testIndexerState, ~entityConfig: Internal.entityConfig): (
  (string, ~message: string=?) => promise<Internal.entity>
) => {
  async (entityId, ~message=?) => {
    switch getEntityFromState(~state, ~entityConfig, ~entityId, ~methodName="getOrThrow") {
    | Some(entity) => entity
    | None =>
      let msg = switch message {
      | Some(m) => m
      | None => `Entity ${entityConfig.name} with id ${entityId} not found`
      }
      JsError.throwWithMessage(msg)
    }
  }
}

let makeEntitySet = (~state: testIndexerState, ~entityConfig: Internal.entityConfig): (
  Internal.entity => unit
) => {
  entity => {
    if state.processInProgress {
      JsError.throwWithMessage(
        `Cannot call ${entityConfig.name}.set() while indexer.process() is running. ` ++ "Wait for process() to complete before modifying entities directly.",
      )
    }
    let entityDict = switch state.entities->Dict.get(entityConfig.name) {
    | Some(dict) => dict
    | None =>
      let dict = Dict.make()
      state.entities->Dict.set(entityConfig.name, dict)
      dict
    }
    // Outside a handler there's no chain in context, so a per-chain entity has
    // to say which chain the row belongs to.
    let scope = switch entityConfig.table->Table.getChainIdField {
    | None => Internal.CrossChain
    | Some(field) =>
      switch entity->readChainId(~field) {
      | Some(chainId) => Internal.Chain(chainId)
      | None =>
        JsError.throwWithMessage(
          `${entityConfig.name}.set() requires a \`${field.fieldName}\` because the entity is per-chain. Pass it alongside the entity fields.`,
        )
      }
    }
    entityDict->Dict.set(
      rowKey(~table=entityConfig.table, ~scope, ~entityId=entity.id->EntityId.unsafeOfString),
      copyEntity(entity),
    )
  }
}

let makeEntityGetAll = (~state: testIndexerState, ~entityConfig: Internal.entityConfig): (
  unit => promise<array<Internal.entity>>
) => {
  async () => {
    if state.processInProgress {
      JsError.throwWithMessage(
        `Cannot call ${entityConfig.name}.getAll() while indexer.process() is running. ` ++ "Wait for process() to complete before accessing entities directly.",
      )
    }
    let entityDict = state.entities->Dict.get(entityConfig.name)->Option.getOr(Dict.make())
    entityDict->Dict.valuesToArray->Array.map(copyEntity)
  }
}

// The same filter syntax as `context.X.getWhere` in a handler, matched against
// the store instead of a database. A per-chain entity's rows carry their chain
// id, so `{chainId: {_eq: 1}}` is what narrows an id that exists on several
// chains.
let makeEntityGetWhere = (~state: testIndexerState, ~entityConfig: Internal.entityConfig): (
  dict<dict<unknown>> => promise<array<Internal.entity>>
) => {
  async filter => {
    if state.processInProgress {
      JsError.throwWithMessage(
        `Cannot call ${entityConfig.name}.getWhere() while indexer.process() is running. ` ++ "Wait for process() to complete before accessing entities directly.",
      )
    }
    let matcher =
      filter
      ->EntityFilter.parseOrThrow(~entityName=entityConfig.name, ~table=entityConfig.table)
      ->EntityFilter.makeMatcher(~table=entityConfig.table)
    let entityDict = state.entities->Dict.get(entityConfig.name)->Option.getOr(Dict.make())
    entityDict->Dict.valuesToArray->Array.filter(matcher)->Array.map(copyEntity)
  }
}

type entityOperations = {
  get: string => promise<option<Internal.entity>>,
  getAll: unit => promise<array<Internal.entity>>,
  getWhere: dict<dict<unknown>> => promise<array<Internal.entity>>,
  getOrThrow: (string, ~message: string=?) => promise<Internal.entity>,
  set: Internal.entity => unit,
}

// The storage interface for a run that stores nothing: the run's rows are in
// Rust, seeded from what the test indexer holds.
let inMemoryStorage: Persistence.storage = {
  name: "test-inmemory",
  entityStoreName: _ => "test-inmemory",
  // The test indexer keeps no effect cache: an empty result makes the effect
  // recompute.
  loadEffectCacheOrThrow: async (~filter as _, ~table as _) => [],
  dumpEffectCache: async () => (),
  reset: async () => (),
  registerEffects: async (~effects as _) =>
    JsError.throwWithMessage(
      "TestIndexer: deliveries are never sent. The runner turns them off, so this should be unreachable.",
    ),
  readPendingDeliveries: async (~effectId as _, ~chainId as _, ~after as _, ~limit as _) =>
    JsError.throwWithMessage(
      "TestIndexer: deliveries are never sent. The runner turns them off, so this should be unreachable.",
    ),
  countPendingDeliveries: async (~effectId as _, ~chainId as _, ~after as _, ~upTo as _) =>
    JsError.throwWithMessage(
      "TestIndexer: deliveries are never sent. The runner turns them off, so this should be unreachable.",
    ),
  recordDeliveryOutcomes: async (~succeeded as _, ~failed as _, ~givenUp as _) =>
    JsError.throwWithMessage(
      "TestIndexer: deliveries are never sent. The runner turns them off, so this should be unreachable.",
    ),
  close: async () => (),
}

// The `simulate` items as the JSON the Rust source reads: a bigint as its
// decimal string, bytes as 0x hex.
let simulateJsonOf: array<
  JSON.t,
> => string = %raw(`items => JSON.stringify(items, function (key, value) {
  const raw = this[key];
  if (typeof raw === "bigint") return raw.toString();
  if (raw instanceof Uint8Array) return "0x" + Buffer.from(raw).toString("hex");
  return value;
})`)

// User handlers register into the process-global HandlerRegister as an import
// side effect. Capture the resolved registrations once per process (imports are
// module-cached anyway) and reuse them across every createTestIndexer run, so
// the global registration cycle runs a single time and never races.
let registrationsRef: ref<option<promise<HandlerRegister.registrations>>> = ref(None)
let getRegistrations = (~config, ~logger) =>
  switch registrationsRef.contents {
  | Some(promise) => promise
  | None =>
    let promise =
      HandlerLoader.getAutoLoadFiles(~config)->Promise.then(autoLoadFiles =>
        HandlerLoader.registerAllHandlers(~config, ~logger, ~autoLoadFiles)
      )
    registrationsRef := Some(promise)
    promise
  }

// One per process: a file strategy opens its file once, not per test indexer.
// Silent everywhere unless LOG_LEVEL asks otherwise: a test's output is its
// assertions.
let logger = Lazy.make(Logger.forTestIndexer)

let createTestIndexer = (): t<'processConfig> => {
  let config = Config.load()
  let logger = logger->Lazy.get
  let allEntities = config.userEntities
  let entities = Dict.make()
  let entityConfigs = Dict.make()
  allEntities->Array.forEach(entityConfig => {
    entities->Dict.set(entityConfig.name, Dict.make())
    entityConfigs->Dict.set(entityConfig.name, entityConfig)
  })

  let chainConfigs = config.chainMap->ChainMap.values
  let contractMapping = config.contractMapping
  let ecosystem = config.ecosystem.name
  let addresses = AddressRows.Table.make()
  addresses->AddressRows.seedConfigAddresses(~chainConfigs, ~ecosystem, ~contractMapping)

  let state = {
    processInProgress: false,
    progressBlockByChain: Dict.make(),
    entities,
    entityConfigs,
    addresses,
    contractMapping,
    processChanges: [],
    effectCallsByCheckpoint: Dict.make(),
    stagedBatches: [],
    unappliedAddresses: [],
  }

  let storage = inMemoryStorage

  // Build entity operations for each user entity
  let entityOpsDict: dict<entityOperations> = Dict.make()
  allEntities->Array.forEach(entityConfig => {
    entityOpsDict->Dict.set(
      entityConfig.name,
      {
        get: makeEntityGet(~state, ~entityConfig),
        getAll: makeEntityGetAll(~state, ~entityConfig),
        getWhere: makeEntityGetWhere(~state, ~entityConfig),
        getOrThrow: makeEntityGetOrThrow(~state, ~entityConfig),
        set: makeEntitySet(~state, ~entityConfig),
      },
    )
  })

  // Build chain info from config (similar to Main.getGlobalIndexer but static)
  let chainIds = []
  let chains = Utils.Object.createNullObject()
  config.chainMap
  ->ChainMap.values
  ->Array.forEach(chainConfig => {
    let chainIdStr = chainConfig.id->ChainId.toString
    chainIds->Array.push(chainConfig.id)->ignore

    let chainObj = Utils.Object.createNullObject()
    chainObj
    ->Utils.Object.definePropertyWithValue("id", {enumerable: true, value: chainConfig.id})
    ->Utils.Object.definePropertyWithValue(
      "startBlock",
      {enumerable: true, value: chainConfig->Config.startBlockOrZero},
    )
    ->Utils.Object.definePropertyWithValue(
      "endBlock",
      {enumerable: true, value: chainConfig.endBlock},
    )
    ->Utils.Object.definePropertyWithValue("name", {enumerable: true, value: chainConfig.name})
    ->Utils.Object.definePropertyWithValue("isRealtime", {enumerable: true, value: false})
    ->ignore

    // Add contracts to chain object
    chainConfig.contracts->Array.forEach(contract => {
      let contractObj = Utils.Object.createNullObject()
      contractObj
      ->Utils.Object.definePropertyWithValue("name", {enumerable: true, value: contract.name})
      ->Utils.Object.definePropertyWithValue("abi", {enumerable: true, value: contract.abi})
      ->Utils.Object.defineProperty(
        "addresses",
        {
          enumerable: true,
          get: () => {
            if state.processInProgress {
              JsError.throwWithMessage(
                `Cannot access ${contract.name}.addresses while indexer.process() is running. ` ++ "Wait for process() to complete before reading contract addresses.",
              )
            }
            let contractId = state.contractMapping->ContractMapping.idOfOrThrow(contract.name)
            state.addresses
            ->AddressRows.Table.rows
            ->Array.filter(row => row.chainId === chainConfig.id && row.contractId === contractId)
            ->renderRows(~config)
          },
        },
      )
      ->ignore

      chainObj
      ->Utils.Object.definePropertyWithValue(contract.name, {enumerable: true, value: contractObj})
      ->ignore
    })

    chains
    ->Utils.Object.definePropertyWithValue(chainIdStr, {enumerable: true, value: chainObj})
    ->ignore

    if chainConfig.name !== chainIdStr {
      chains
      ->Utils.Object.definePropertyWithValue(chainConfig.name, {enumerable: false, value: chainObj})
      ->ignore
    }
  })

  // Build the result object with process + entity operations + chain info
  let result: dict<unknown> = Dict.make()
  result->Dict.set("chainIds", chainIds->(Utils.magic: array<ChainId.t> => unknown))
  result->Dict.set("chains", chains->(Utils.magic: {..} => unknown))
  entityOpsDict
  ->Dict.toArray
  ->Array.forEach(((name, ops)) => {
    // Expose the capitalized accessor (indexer.Pool_snapshots) the generated
    // types declare, matching the handler-context keys.
    result->Dict.set(name->Utils.String.capitalize, ops->(Utils.magic: entityOperations => unknown))
  })

  result->Dict.set(
    "process",
    (
      async processConfig => {
        // Keep every await below `state.processInProgress = true`: the body
        // runs synchronously up to its first await, which is what makes a
        // second concurrent call see the flag and reject.
        if state.processInProgress {
          JsError.throwWithMessage(
            "createTestIndexer process is already running. Only one process call is allowed at a time",
          )
        }

        // Parse and validate processConfig
        let parsedConfig = try processConfig->S.parseOrThrow(processConfigSchema) catch {
        | S.Raised(exn) =>
          JsError.throwWithMessage(
            `Invalid processConfig: ${exn->Utils.prettifyExn->(Utils.magic: exn => string)}`,
          )
        }
        let rawChains = parsedConfig["chains"]
        let chainKeys = rawChains->Dict.keysToArray

        if chainKeys->Array.length === 0 {
          JsError.throwWithMessage("createTestIndexer requires at least one chain to be defined")
        }

        // Sort chain keys by chain ID for deterministic ordering
        let sortedChainKeys = chainKeys->Array.copy
        sortedChainKeys->Array.sort((a, b) => {
          let aId = a->Int.fromString->Option.getOr(0)
          let bId = b->Int.fromString->Option.getOr(0)
          Int.compare(aId, bId)
        })

        // Parse and validate the block ranges upfront before running any chain.
        let chainEntries = sortedChainKeys->Array.map(chainIdStr => {
          let rawChainConfig = rawChains->Dict.getUnsafe(chainIdStr)
          if chainIdStr->Int.fromString->Option.isNone {
            JsError.throwWithMessage(
              `Invalid chain ID "${chainIdStr}": expected a numeric chain ID`,
            )
          }
          let processChainConfig = parseBlockRange(
            ~chainIdStr,
            ~config,
            ~rawChainConfig,
            ~progressBlock=state.progressBlockByChain->Dict.get(chainIdStr),
          )
          (chainIdStr, rawChainConfig, processChainConfig)
        })

        // Reset processChanges for this run, and drop the calls of a run that
        // failed before its checkpoints were written.
        state.processChanges = []
        state.effectCallsByCheckpoint = Dict.make()

        let runChainInProcess = async ((
          chainIdStr,
          rawChainConfig: rawChainConfig,
          processChainConfig: chainConfig,
        )) => {
          // A run that failed can leave batches it staged but never saw commit:
          // they belong to its indexer, not this one.
          state.stagedBatches = []
          state.unappliedAddresses = []
          let registrations = await getRegistrations(~config, ~logger)
          let simulateByChainId = Dict.make()
          switch rawChainConfig.simulate {
          | Some(items) => simulateByChainId->Dict.set(chainIdStr, items->simulateJsonOf)
          | None => ()
          }

          let hostStateRef = ref(None)
          // Stop the loop and let any in-flight processing/write settle, so a
          // finished run leaves nothing driving the shared state into the next.
          let cleanup = async () => {
            switch hostStateRef.contents {
            | Some(hostState) =>
              hostState->HostState.stop
              while hostState->HostState.isRunningHandlers {
                await Utils.delay(0)
              }
            | None => ()
            }
          }
          try {
            await Promise.make((resolve, reject) => {
              // Made per chain, so later chains in the same process() call
              // see contracts registered by earlier ones.
              let indexer = makeIndexer(
                ~config,
                ~chainId=chainIdStr,
                ~processChainConfig,
                ~addresses=state.addresses->AddressRows.Table.rows,
              )
              let batchChanges = BatchChanges.make()
              let hostState = HostState.makeFromDbState(
                ~config,
                ~logger,
                ~storage,
                ~indexer,
                ~onRowStored=stored => batchChanges->BatchChanges.record(stored),
                ~onStaged=batch =>
                  state.stagedBatches
                  ->Array.push((batch, batchChanges->BatchChanges.take))
                  ->ignore,
                // A write that lands after this run stopped belongs to its
                // indexer alone: the next run has reset what it would apply to.
                ~onCommitted=frontier =>
                  switch hostStateRef.contents {
                  | Some(hostState) if hostState->HostState.isStopped => ()
                  | _ => state->applyCommitted(~config, ~indexer, ~frontier)
                  },
                ~registrations,
                ~simulateByChainId,
                ~abortsRuns=Testing.abortsRuns.contents,
                ~effectRetries=false,
                ~effectCallRecorder=state->recordEffectCall,
                ~runsDeliveries=false,
                ~onError=errHandler => {
                  errHandler->ErrorHandling.log
                  reject(
                    switch errHandler->ErrorHandling.toExn {
                    // A value storage can't take: which table, and why.
                    | Persistence.StorageError({message, reason}) =>
                      Utils.Error.make(
                        `${message}: ${reason->Utils.exnMessage->Option.getOr("unknown reason")}`,
                      )
                    | exn => exn
                    },
                  )
                },
                // Caught up: resolve the run instead of exiting the process.
                ~onExit=() => resolve(),
              )
              hostStateRef := Some(hostState)
              hostState->RuntimeHost.start
              // The run reads entities from Rust, which holds none yet: the
              // ones earlier runs and the test set are handed over before its
              // first batch.
              state->seedEntities(~indexer)
            })
            await cleanup()
          } catch {
          | exn =>
            await cleanup()
            throw(exn)
          }
        }

        state.processInProgress = true
        try {
          for idx in 0 to chainEntries->Array.length - 1 {
            await runChainInProcess(chainEntries->Array.getUnsafe(idx))
          }
          state.processInProgress = false
          {changes: state.processChanges}
        } catch {
        | exn =>
          state.processInProgress = false
          throw(exn->Utils.prettifyExn)
        }
      }
    )->(Utils.magic: ('a => promise<processResult>) => unknown),
  )

  result->(Utils.magic: dict<unknown> => t<'processConfig>)
}
