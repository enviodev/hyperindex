// A per-chain entity's rows must never dedup or merge across chains, so both
// the load-group key and the storage query carry the scope.
let scopeKeySuffix = (scope: Internal.chainScope) =>
  switch scope {
  | CrossChain => ""
  | Chain(chainId) => `.${chainId->ChainId.toString}`
  }

// A load reads the same rows however often it runs, so it waits out a database
// outage. An indexer stopped meanwhile has already reported why.
let loadUntilReachable = async (indexerState, ~operation, load) =>
  switch await indexerState->ConnectionRetry.retryUntilReachable(~operation, load) {
  | Some(rows) => rows
  | None => JsError.throwWithMessage(`${operation} was cut off: the indexer stopped`)
  }

let loadById = (
  ~loadManager,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~indexerState,
  ~shouldGroup,
  ~entityId,
) => {
  let inMemTable = indexerState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
  // The ids here are typed as strings but hold whatever scalar the id is.
  let entityIdToKey =
    inMemTable.entityIdToKey->(Utils.magic: (EntityId.t => string) => string => string)
  switch inMemTable.latestEntityChangeById->Utils.Dict.dangerouslyGetNonOption(
    entityIdToKey(entityId),
  ) {
  // A row already in memory is final, so even a grouped call skips the load
  // manager: grouping it would only resolve it a tick later to the same value.
  | Some(change) => Promise.resolve(change->InMemoryTable.Entity.mapChangeToEntity)
  | None =>
    let key = `${entityConfig.name}.get${scope->scopeKeySuffix}`
    let load = async (idsToLoad, ~onError as _) => {
      let storage = indexerState->IndexerState.storage
      let storageName = storage.entityStoreName(entityConfig)
      let timerRef =
        indexerState->IndexerState.startStorageLoad(~storage=storageName, ~operation=key)

      // Since LoadManager.call prevents registering entities already in the in-memory store,
      // we can be sure that we load only the new ones.
      let dbEntities = try {
        (
          await indexerState->loadUntilReachable(~operation=key, () =>
            storage.loadOrThrow(
              ~table=entityConfig.table,
              ~filter=EntityFilter.byIds(idsToLoad)->EntityFilter.scoped(
                ~table=entityConfig.table,
                ~scope,
              ),
            )
          )
        )->(Utils.magic: array<unknown> => array<Internal.entity>)
      } catch {
      | Persistence.StorageError({message, reason}) =>
        reason->ErrorHandling.mkLogAndRaise(
          ~logger=indexerState->IndexerState.loggerForScope(scope),
          ~msg=message,
        )
      }

      let entitiesMap = Dict.make()

      //Set the entity in the in memory store
      for idx in 0 to dbEntities->Array.length - 1 {
        let entity = dbEntities->Array.getUnsafe(idx)
        entitiesMap->Dict.set(entityIdToKey(entity.id), entity)
      }
      let committedCheckpointId = indexerState->IndexerState.committedCheckpointIdFor(~scope)
      idsToLoad->Array.forEach(entityId => {
        inMemTable->InMemoryTable.Entity.initValue(
          ~committedCheckpointId,
          ~entityId=entityId->EntityId.unsafeOfString,
          ~entity=entitiesMap->Utils.Dict.dangerouslyGetNonOption(entityIdToKey(entityId)),
        )
      })

      indexerState->IndexerState.endStorageLoad(
        timerRef,
        ~storage=storageName,
        ~operation=key,
        ~whereSize=idsToLoad->Array.length,
        ~size=dbEntities->Array.length,
      )
    }

    loadManager->LoadManager.call(
      ~key,
      ~load,
      ~shouldGroup,
      ~hasher=entityIdToKey,
      ~getUnsafeInMemory=inMemTable->InMemoryTable.Entity.getUnsafe,
      ~hasInMemory=hash => inMemTable.latestEntityChangeById->Dict.has(hash),
      ~input=entityId,
    )
  }
}

type attemptOutcome =
  // `shouldCache` is the attempt's `context.cache` when it returned.
  | Returned({output: Internal.effectOutput, shouldCache: bool})
  // The attempt's effect run gives the failure warning its logger.
  | Failed({exn: exn, effectRun: RunScope.effectRun})

let makeTimeoutError: string => exn = %raw(`(message) => {
  const error = new Error(message);
  // Thrown by Envio, not by the effect's function: no frames to show.
  error.stack = "Error: " + message;
  return error;
}`)

// One run of the effect's function, ended by the timeout of an explicit mode.
// JavaScript can't stop a timed-out run, so its later outcome is ignored.
let runAttempt = (
  ~effect: Internal.effect,
  ~arg: Internal.effectArgs,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~clock: Clock.t,
) =>
  Promise.make((resolve, _) => {
    let context = arg.makeContext()
    let effectRun = context->RunScope.effectRunOf
    let fail = exn => Failed({exn, effectRun})
    let timerRef = inMemTable.stats->EffectState.startCall
    let timer = ref(None)
    let isSettled = ref(false)
    let settle = outcome =>
      if !isSettled.contents {
        isSettled := true
        timer.contents->Option.forEach(clock.clearTimeout)
        inMemTable.stats->EffectState.endCall(~startTimerRef=timerRef)
        resolve(outcome)
      }
    switch effect.mode {
    | ReadWithSpeculativeInput({timeoutMs}) =>
      timer :=
        Some(
          clock.setTimeout(
            ~label="effect timeout",
            () =>
              if !isSettled.contents {
                inMemTable.stats->EffectState.recordTimeout
                settle(
                  fail(
                    makeTimeoutError(
                      `Effect "${effect.name}" did not finish within its timeout of ${EffectOptions.formatDuration(
                          timeoutMs,
                        )}.`,
                    ),
                  ),
                )
              },
            timeoutMs,
          ),
        )
    | DeprecatedReadWithSpeculativeInput => ()
    }
    let run = try RunScope.enterEffect(context, () =>
      effect.handler({input: arg.input, context})
    ) catch {
    | exn => Promise.reject(exn)
    }
    run
    ->Promise.thenResolve(output =>
      settle(
        effectRun.sawAbort
          ? fail(PreloadAbort.error)
          : Returned({output, shouldCache: context.cache}),
      )
    )
    ->Utils.Promise.catchResolve(exn => settle(fail(exn->Utils.prettifyExn)))
    ->ignore
  })

// The wait after the n-th failed attempt: min(initial * factor^(n-1), max).
let backoffMs = (backoff: Internal.effectBackoff, ~failures) =>
  Math.min(
    backoff.initialMs->Int.toFloat *. Math.pow(backoff.factor, ~exp=(failures - 1)->Int.toFloat),
    backoff.maxMs->Int.toFloat,
  )->Float.toInt

let cutText = (text, ~limit) =>
  if text->String.length > limit {
    `${text->String.slice(~start=0, ~end=limit)}… (${(text->String.length - limit)
        ->Int.toString} more characters)`
  } else {
    text
  }

// The thrown value as a user reads it: the message, after the error's name only
// when that says more than "Error" (TypeError, ContractFunctionRevertedError),
// and the stack frames without the first line, which repeats them.
// A thrown value that can't be turned into text, such as Object.create(null),
// is named as such rather than failing the retry.
let describeError: exn => (string, option<string>) = %raw(`(error) => {
  try {
    if (error instanceof Error) {
      const text = error.name === "Error" ? error.message : error.name + ": " + error.message;
      const lines = typeof error.stack === "string" ? error.stack.split("\n") : [];
      const firstFrame = lines.findIndex((line) => /^\s+at /.test(line));
      const frames = firstFrame === -1 ? "" : lines.slice(firstFrame).join("\n");
      return [String(text), frames === "" ? undefined : frames];
    }
    return [String(error), undefined];
  } catch {
    return ["A value that can't be printed", undefined];
  }
}`)

let failureWarning = `failed and is being retried. Indexing waits until its function returns. If this failure will not pass for the input, catch it in the effect's function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.`

let warnFailure = (
  ~effect: Internal.effect,
  ~arg: Internal.effectArgs,
  ~exn,
  ~effectRun,
  ~attempt,
  ~failingForMs,
  ~retryInMillis,
  ~failedAttemptsNotLogged,
) => {
  let input = try arg.input->S.reverseConvertToJsonStringOrThrow(effect.input) catch {
  | _ => arg.cacheKey
  }
  let (error, stack) = exn->describeError
  let fields = Dict.fromArray([
    ("input", input->cutText(~limit=1000)->JSON.Encode.string),
    ("error", error->cutText(~limit=2000)->JSON.Encode.string),
  ])
  stack->Option.forEach(stack =>
    fields->Dict.set("stack", stack->cutText(~limit=4000)->JSON.Encode.string)
  )
  fields->Dict.set("attempt", attempt->JSON.Encode.int)
  fields->Dict.set("failingForSeconds", (failingForMs /. 1000.)->Math.floor->JSON.Encode.float)
  fields->Dict.set("retryInMillis", retryInMillis->JSON.Encode.int)
  fields->Dict.set("failedAttemptsNotLogged", failedAttemptsNotLogged->JSON.Encode.int)
  effectRun
  ->RunScope.effectLogger
  ->Logger.warn(`Effect "${effect.name}" ${failureWarning}`, ~params=fields)
}

// Runs each argument's call as soon as the rate limit has a slot for it.
let rec executeWithRateLimit = (
  ~effectArgs: array<Internal.effectArgs>,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~call: Internal.effectArgs => promise<unit>,
  ~isFromQueue: bool,
) => {
  let promises = []

  switch inMemTable.rateLimitState {
  | None =>
    // No rate limiting - execute all immediately
    for idx in 0 to effectArgs->Array.length - 1 {
      promises->Array.push(call(effectArgs->Array.getUnsafe(idx)))->ignore
    }

  | Some(state) =>
    let now = state.clock.now()

    // Check if we need to reset the window
    if now >= state.windowStartTime +. state.durationMs->Int.toFloat {
      state.availableCalls = state.callsPerDuration
      state.windowStartTime = now
      state.nextWindowPromise = None
    }

    // Split into immediate and queued
    let immediateCount = Math.Int.min(state.availableCalls, effectArgs->Array.length)
    let immediateArgs = effectArgs->Array.slice(~start=0, ~end=immediateCount)
    let queuedArgs = effectArgs->Array.slice(~start=immediateCount)

    // Update available calls
    state.availableCalls = state.availableCalls - immediateCount

    // Call immediate effects
    for idx in 0 to immediateArgs->Array.length - 1 {
      promises->Array.push(call(immediateArgs->Array.getUnsafe(idx)))->ignore
    }

    if immediateCount > 0 && isFromQueue {
      inMemTable.stats->EffectState.queueDequeued(~count=immediateCount)
    }

    // Handle queued items
    if queuedArgs->Utils.Array.notEmpty {
      if !isFromQueue {
        inMemTable.stats->EffectState.queueEnqueued(~count=queuedArgs->Array.length)
      }

      let millisUntilReset = ref(0)
      let nextWindowPromise = switch state.nextWindowPromise {
      | Some(p) => p
      | None =>
        millisUntilReset :=
          (state.windowStartTime +. state.durationMs->Int.toFloat -. now)->Float.toInt
        let p =
          state.clock->Clock.delay(~label="effect rate limit window", millisUntilReset.contents)
        state.nextWindowPromise = Some(p)
        p
      }

      // Wait for next window and recursively process queue
      promises
      ->Array.push(
        nextWindowPromise
        ->Promise.then(() => {
          if millisUntilReset.contents > 0 {
            inMemTable.stats->EffectState.addQueueWaitSeconds(
              ~seconds=millisUntilReset.contents->Int.toFloat /. 1000.,
            )
          }
          executeWithRateLimit(~effectArgs=queuedArgs, ~inMemTable, ~call, ~isFromQueue=true)
        })
        ->Utils.Promise.ignoreValue,
      )
      ->ignore
    }
  }

  // Wait for all to complete
  promises->Promise.all->Utils.Promise.ignoreValue
}

// A call asked for by a preload run makes one attempt; a failed one aborts the
// preload runs waiting on it. A handler's run retries a read until an attempt
// returns, waiting on the backoff and taking a rate-limit slot per attempt.
let rec runCall = (
  arg: Internal.effectArgs,
  ~effect: Internal.effect,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~indexerState,
  ~onError,
  ~failures=0,
  ~firstFailureAt=?,
) => {
  let clock = indexerState->IndexerState.clock
  runAttempt(~effect, ~arg, ~inMemTable, ~clock)->Promise.then(outcome =>
    switch outcome {
    | Returned({output, shouldCache}) =>
      inMemTable->InMemoryStore.setEffectOutput(
        ~chainId=arg.chainId,
        ~checkpointId=arg.checkpointId,
        ~cacheKey=arg.cacheKey,
        ~output,
        ~shouldCache,
      )
      Promise.resolve()
    | Failed(_) if arg.isPreload =>
      // The effect's own error is not kept: the handler's run calls again and
      // reports it if it fails there too.
      inMemTable.stats->EffectState.recordPreloadAbort
      onError(~inputKey=arg.cacheKey, ~exn=PreloadAbort.error)
      Promise.resolve()
    | Failed({exn, effectRun}) =>
      switch effect.mode {
      | ReadWithSpeculativeInput({backoff}) if indexerState->IndexerState.effectRetries =>
        let failures = failures + 1
        let now = clock.now()
        let firstFailureAt = firstFailureAt->Option.getOr(now)
        let waitMs = backoff->backoffMs(~failures)
        switch inMemTable.stats->EffectState.recordRetriedFailure {
        | Some(failedAttemptsNotLogged) =>
          warnFailure(
            ~effect,
            ~arg,
            ~exn,
            ~effectRun,
            ~attempt=failures,
            ~failingForMs=now -. firstFailureAt,
            ~retryInMillis=waitMs,
            ~failedAttemptsNotLogged,
          )
        | None => ()
        }
        inMemTable.stats->EffectState.startRetryWait
        clock
        ->Clock.delay(~label="effect retry", waitMs)
        ->Promise.then(() => {
          inMemTable.stats->EffectState.endRetryWait
          executeWithRateLimit(
            ~effectArgs=[arg],
            ~inMemTable,
            // Checked when the slot comes up, which can be a window later.
            ~call=arg =>
              if indexerState->IndexerState.isStopped {
                onError(~inputKey=arg.cacheKey, ~exn)
                Promise.resolve()
              } else {
                arg->runCall(
                  ~effect,
                  ~inMemTable,
                  ~indexerState,
                  ~onError,
                  ~failures,
                  ~firstFailureAt,
                )
              },
            ~isFromQueue=false,
          )
        })
      | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
        onError(~inputKey=arg.cacheKey, ~exn)
        Promise.resolve()
      }
    }
  )
}

let loadEffect = (
  ~loadManager,
  ~effect: Internal.effect,
  ~effectArgs: Internal.effectArgs,
  ~scope: Internal.chainScope,
  ~indexerState,
  ~shouldGroup,
) => {
  let effectName = effect.name
  let inMemTable = indexerState->InMemoryStore.getEffectInMemTable(~effect, ~scope)
  let table = inMemTable.table
  let tableName = table.tableName
  // The operation key must differ per scope so chain-scoped calls with the same
  // input never dedup across chains. Cross-chain keeps the bare effect name so
  // the storage-load metric stays stable.
  let key = switch scope {
  | CrossChain => `${effectName}.effect`
  | Chain(chainId) => `${effectName}.effect.${chainId->ChainId.toString}`
  }

  let load = async (args, ~onError) => {
    let idsToLoad = args->Array.map((arg: Internal.effectArgs) => arg.cacheKey)
    let idsFromCache = Utils.Set.make()

    if indexerState->IndexerState.storedEffectCaches->Dict.has(tableName) {
      let storage = indexerState->IndexerState.storage
      let timerRef =
        indexerState->IndexerState.startStorageLoad(~storage=storage.name, ~operation=key)
      let {outputSchema} = effect.storageMeta

      let dbEntities = try {
        (await storage.loadOrThrow(~table, ~filter=EntityFilter.byIds(idsToLoad)))->(
          Utils.magic: array<unknown> => array<Internal.effectCacheItem>
        )
      } catch {
      | exn =>
        indexerState
        ->IndexerState.loggerForScope(scope)
        ->Logger.warn(
          `Failed to load cache effect cache. The indexer will continue working, but the effect will not be able to use the cache.`,
          ~params={"err": exn->Utils.prettifyExn, "effect": effectName},
        )
        []
      }

      dbEntities->Array.forEach(dbEntity => {
        try {
          let output = dbEntity.output->S.parseOrThrow(outputSchema)
          idsFromCache->Utils.Set.add(dbEntity.id)->ignore
          inMemTable->InMemoryStore.initEffectOutputFromDb(
            ~chainId=effectArgs.chainId,
            ~cacheKey=dbEntity.id,
            ~output,
          )
        } catch {
        | S.Raised(error) =>
          inMemTable->EffectState.recordInvalidation
          indexerState
          ->IndexerState.loggerForScope(scope)
          ->Logger.trace(
            "Invalidated effect cache",
            ~params={"input": dbEntity.id, "effect": effectName, "err": error->S.Error.message},
          )
        }
      })

      indexerState->IndexerState.endStorageLoad(
        timerRef,
        ~storage=storage.name,
        ~operation=key,
        ~whereSize=idsToLoad->Array.length,
        ~size=dbEntities->Array.length,
      )
    }

    let remainingCallsCount = idsToLoad->Array.length - idsFromCache->Utils.Set.size
    if remainingCallsCount > 0 {
      let argsToCall = []
      for idx in 0 to args->Array.length - 1 {
        let arg = args->Array.getUnsafe(idx)
        if !(idsFromCache->Utils.Set.has(arg.cacheKey)) {
          argsToCall->Array.push(arg)->ignore
        }
      }

      if argsToCall->Utils.Array.notEmpty {
        await executeWithRateLimit(
          ~effectArgs=argsToCall,
          ~inMemTable,
          ~call=arg => arg->runCall(~effect, ~inMemTable, ~indexerState, ~onError),
          ~isFromQueue=false,
        )
      }
    }
  }

  loadManager->LoadManager.call(
    ~key,
    ~load,
    ~shouldGroup,
    ~hasher=args => args.cacheKey,
    ~getUnsafeInMemory=hash => inMemTable->InMemoryStore.getEffectOutputUnsafe(hash),
    ~hasInMemory=hash => inMemTable->InMemoryStore.hasEffectOutput(hash),
    ~input=effectArgs,
  )
}

let loadByParsedFilter = (
  ~loadManager,
  ~entityConfig: Internal.entityConfig,
  ~scope: Internal.chainScope,
  ~indexerState,
  ~shouldGroup,
  ~filter: EntityFilter.t,
) => {
  let key =
    filter->EntityFilter.toOperationKey(~entityName=entityConfig.name) ++ scope->scopeKeySuffix
  let inMemTable = indexerState->InMemoryStore.getInMemTable(~entityConfig, ~scope)

  let load = async (filters: array<EntityFilter.t>, ~onError as _) => {
    let storage = indexerState->IndexerState.storage
    let storageName = storage.entityStoreName(entityConfig)

    let timerRef = indexerState->IndexerState.startStorageLoad(~storage=storageName, ~operation=key)

    let size = ref(0)

    filters->Array.forEach(filter =>
      inMemTable->InMemoryTable.Entity.addEmptyIndex(~filter, ~table=entityConfig.table)
    )

    // Any non-derived field can be filtered on, so the columns this query reads
    // are indexed on demand before it runs rather than promised by the schema.
    // Inside the load timing: waiting on the build is time the handler spends
    // waiting for this operation, and it's the only thing that explains an
    // occasional very slow getWhere.
    await storage.ensureQueryIndexes(~entityConfig, ~scope, ~filters)

    // Loading a superset of rows via a merged query is safe: every loaded
    // entity is matched against all registered indexes, not only the
    // query's own filter.
    let queries = filters->EntityFilter.merge

    let _ = await queries
    ->Array.map(async filter => {
      try {
        let entities =
          (
            await indexerState->loadUntilReachable(~operation=key, () =>
              storage.loadOrThrow(
                ~table=entityConfig.table,
                ~filter=filter->EntityFilter.scoped(~table=entityConfig.table, ~scope),
              )
            )
          )->(Utils.magic: array<unknown> => array<Internal.entity>)

        let committedCheckpointId = indexerState->IndexerState.committedCheckpointIdFor(~scope)
        entities->Array.forEach(entity => {
          inMemTable->InMemoryTable.Entity.initValue(
            ~committedCheckpointId,
            ~entityId=entity.id->EntityId.unsafeOfString,
            ~entity=Some(entity),
          )
        })

        // Every row this filter's values could match is now in the table, so a
        // later getWhere naming any of them needs no round trip of its own.
        inMemTable->InMemoryTable.Entity.recordLoadedValues(~filter, ~table=entityConfig.table)

        size := size.contents + entities->Array.length
      } catch {
      | Persistence.StorageError({message, reason}) =>
        reason->ErrorHandling.mkLogAndRaise(
          // The executed query might be merged from multiple getWhere calls, so
          // report it as the operation users write with the values bound to its
          // placeholders, instead of an internal filter representation they
          // never constructed.
          ~logger=indexerState
          ->IndexerState.loggerForScope(scope)
          ->Logger.withFields({
            "operation": key,
            "params": filter->EntityFilter.getParams,
          }),
          ~msg=message,
        )
      }
    })
    ->Promise.all

    indexerState->IndexerState.endStorageLoad(
      timerRef,
      ~storage=storageName,
      ~operation=key,
      ~whereSize=queries->Array.reduce(0, (acc, query) => acc + query->EntityFilter.valuesCount),
      ~size=size.contents,
    )
  }

  // Keying an _in walks every value, so it's computed once here and handed to
  // the load manager rather than recomputed by the hasher.
  let filterKey = filter->EntityFilter.toString(~table=entityConfig.table)

  if !(inMemTable->InMemoryTable.Entity.hasIndex)(filterKey) {
    inMemTable->InMemoryTable.Entity.tryIndexFromLoadedValues(~filter, ~table=entityConfig.table)
  }

  loadManager->LoadManager.call(
    ~key,
    ~load,
    ~input=filter,
    ~shouldGroup,
    ~hasher=_ => filterKey,
    ~getUnsafeInMemory=inMemTable->InMemoryTable.Entity.getUnsafeOnIndex,
    ~hasInMemory=inMemTable->InMemoryTable.Entity.hasIndex,
  )
}

let loadByFilter = (
  ~loadManager,
  ~entityConfig: Internal.entityConfig,
  ~scope,
  ~indexerState,
  ~shouldGroup,
  ~filter: dict<dict<unknown>>,
) =>
  // Rejecting rather than throwing keeps a bad filter failing only its own
  // call, even when the caller batches several with Promise.all.
  try {
    loadByParsedFilter(
      ~loadManager,
      ~entityConfig,
      ~scope,
      ~indexerState,
      ~shouldGroup,
      ~filter=filter->EntityFilter.parseOrThrow(
        ~entityName=entityConfig.name,
        ~table=entityConfig.table,
      ),
    )
  } catch {
  | exn => Promise.reject(exn->Utils.prettifyExn)
  }
