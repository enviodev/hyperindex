type method = [
  | #dumpEffectCache
  | #loadOrThrow
]

type t = {
  loadOrThrowCalls: array<{"filter": dict<dict<unknown>>, "tableName": string}>,
  storage: Persistence.storage,
}

let make = (methods: array<method>, ~dbEntities=[]) => {
  let implement = (method: method, fn) => {
    if methods->Array.includes(method) {
      fn
    } else {
      (() => JsError.throwWithMessage(`storage.${(method :> string)} not implemented`))->Obj.magic
    }
  }

  let implementBody = (method: method, fn) => {
    if methods->Array.includes(method) {
      fn()
    } else {
      JsError.throwWithMessage(`storage.${(method :> string)} not implemented`)
    }
  }

  let loadOrThrowCalls = []

  {
    loadOrThrowCalls,
    storage: {
      name: "mock",
      entityStoreName: _ => "mock",
      dumpEffectCache: implement(#dumpEffectCache, () => Promise.resolve()),
      loadOrThrow: (~filter, ~table: Table.table) => {
        implementBody(#loadOrThrow, () => {
          loadOrThrowCalls
          ->Array.push({
            "filter": filter->EntityFilter.entries,
            "tableName": table.tableName,
          })
          ->ignore
          let rows = switch dbEntities->Array.find(((entityConfig: Internal.entityConfig, _)) =>
            entityConfig.table.tableName === table.tableName
          ) {
          | Some((_, rows)) =>
            let matcher = filter->EntityFilter.makeMatcher(~table)
            rows->Array.filter(row => matcher(row->(Utils.magic: 'entity => Internal.entity)))
          | None => []
          }
          Promise.resolve(rows->(Utils.magic: array<'entity> => array<unknown>))
        })
      },
      ensureQueryIndexes: (~entityConfig as _, ~scope as _, ~filters as _) => Promise.resolve(),
      ensureSchemaIndexes: (~chainIds as _) => Promise.resolve(),
      finalizeBackfill: (~chainIds as _, ~readyAt as _) => Promise.resolve(),
      reset: () => JsError.throwWithMessage("Not implemented"),
      setChainMeta: _ => JsError.throwWithMessage("Not implemented"),
      readFrontier: () => JsError.throwWithMessage("Not implemented"),
      pruneStaleCheckpoints: async (~safeCheckpoints as _) => (),
      pruneStaleEntityHistory: async (~entityConfig as _, ~safeCheckpoints as _) => (),
      getRollbackTargetCheckpoint: (~reorgChainId as _, ~lastKnownValidBlockNumber as _) =>
        JsError.throwWithMessage("Not implemented"),
      getRollbackProgressDiff: (~floors as _) => JsError.throwWithMessage("Not implemented"),
      getRollbackData: (~entityConfig as _, ~floors as _) =>
        JsError.throwWithMessage("Not implemented"),
      writeBatch: (
        ~batch as _,
        ~rollback as _,
        ~checkpoints as _,
        ~config as _,
        ~updatedEffectsCache as _,
        ~updatedEntities as _,
        ~registeredAddresses as _,
        ~deliveries as _,
        ~chainMetaData as _,
        ~onWrite as _,
      ) => JsError.throwWithMessage("Not implemented"),
      registerEffects: (~effects as _) => JsError.throwWithMessage("Not implemented"),
      readPendingDeliveries: (~effectId as _, ~chainId as _, ~after as _, ~limit as _) =>
        JsError.throwWithMessage("Not implemented"),
      countPendingDeliveries: (~effectId as _, ~chainId as _, ~after as _, ~upTo as _) =>
        JsError.throwWithMessage("Not implemented"),
      recordDeliveryOutcomes: (~succeeded as _, ~failed as _, ~givenUp as _) =>
        JsError.throwWithMessage("Not implemented"),
      close: () => Promise.resolve(),
    },
  }
}
