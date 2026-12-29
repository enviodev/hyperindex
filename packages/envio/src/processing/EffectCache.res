// Reads the outputs of effects that storage has, and collects those to store.

// The name metrics have for a read of the effect's outputs.
let operationOf = ({effect, scope}: EffectState.effectOutputs) =>
  switch scope {
  | CrossChain => `${effect.name}.effect`
  | Chain(chainId) => `${effect.name}.effect.${chainId->ChainId.toString}`
  }

// Reads the stored outputs for the inputs. Those that don't fit the output schema of the effect are
// left out, so the effect is called again.
let readStored = async (
  hostState,
  {effect, scope, table} as inMemTable: EffectState.effectOutputs,
  cacheKeys,
  ~onOutput: (string, Internal.effectOutput) => unit,
) => {
  let operation = inMemTable->operationOf
  let storage = hostState->HostState.storage
  let timerRef = hostState->HostState.startStorageLoad(~storage=storage.name, ~operation)
  let {outputSchema} = effect.storageMeta

  let dbEntities = try {
    (await storage.loadEffectCacheOrThrow(~table, ~filter=EntityFilter.byIds(cacheKeys)))->(
      Utils.magic: array<unknown> => array<Internal.effectCacheItem>
    )
  } catch {
  | exn =>
    hostState
    ->HostState.loggerForScope(scope)
    ->Logger.warn(
      `Failed to load cache effect cache. The indexer will continue working, but the effect will not be able to use the cache.`,
      ~params={"err": exn->Utils.prettifyExn, "effect": effect.name},
    )
    []
  }

  dbEntities->Array.forEach(dbEntity =>
    switch dbEntity.output->S.parseOrThrow(outputSchema) {
    | output => onOutput(dbEntity.id, output)
    | exception S.Raised(error) =>
      inMemTable->EffectState.recordInvalidation
      hostState
      ->HostState.loggerForScope(scope)
      ->Logger.trace(
        "Invalidated effect cache",
        ~params={"input": dbEntity.id, "effect": effect.name, "err": error->S.Error.message},
      )
    }
  )

  hostState->HostState.endStorageLoad(
    timerRef,
    ~storage=storage.name,
    ~operation,
    ~whereSize=cacheKeys->Array.length,
    ~size=dbEntities->Array.length,
  )
}

// The outputs events of `cache: true` effects used since the last batch was staged.
let takeUnstagedEffects = (state: HostState.t): array<Persistence.updatedEffectCache> => {
  let cache = state->HostState.storedEffectCaches
  let acc = []
  state
  ->HostState.effectState
  ->EffectState.forEach(inMemTable => {
    let {itemsToStore, effect, invalidationsCount, scope, table} = inMemTable
    if itemsToStore->Map.size > 0 {
      let items = itemsToStore->Map.values->Array.fromIterator
      let effectName = effect.name
      let tableName = table.tableName
      let effectCacheRecord = switch cache->Utils.Dict.dangerouslyGetNonOption(tableName) {
      | Some(c) => c
      | None =>
        let c: Persistence.effectCacheRecord = {effectName, scope, tableName, count: 0}
        cache->Dict.set(tableName, c)
        c
      }
      let shouldInitialize = effectCacheRecord.count === 0
      effectCacheRecord.count = effectCacheRecord.count + items->Array.length - invalidationsCount
      inMemTable->EffectState.commitCacheCount(~count=effectCacheRecord.count)
      acc
      ->Array.push(
        (
          {
            table,
            itemSchema: effect.storageMeta.itemSchema,
            items,
            shouldInitialize,
          }: Persistence.updatedEffectCache
        ),
      )
      ->ignore
    }
    inMemTable.itemsToStore = Map.make()
    inMemTable.invalidationsCount = 0
  })
  acc
}
