type attemptOutcome =
  // `shouldCache` is the attempt's `context.cache` when it returned.
  | Returned({
      output: Internal.effectOutput,
      shouldCache: bool,
      usedOutputs: array<EffectState.usedOutput>,
    })
  // The attempt's effect run gives the failure warning its logger.
  | Failed({exn: exn, effectRun: RunScope.effectRun})

let makeTimeoutError: string => exn = %raw(`(message) => {
  const error = new Error(message);
  // Thrown by Envio, not by the effect's function: no frames to show.
  error.stack = "Error: " + message;
  return error;
}`)

// One run of an effect's function, ended by its timeout when it has one.
// JavaScript can't stop a timed-out run, so its later outcome is ignored.
let runWithTimeout = (
  ~effect: Internal.effect,
  ~timeoutMs: option<int>,
  ~stats: EffectState.effectStats,
  ~clock: Clock.t,
  run: unit => promise<'output>,
): promise<result<'output, exn>> =>
  Promise.make((resolve, _) => {
    let timerRef = stats->EffectState.startCall
    let timer = ref(None)
    let isSettled = ref(false)
    let settle = outcome =>
      if !isSettled.contents {
        isSettled := true
        timer.contents->Option.forEach(clock.clearTimeout)
        resolve(outcome)
      }
    timeoutMs->Option.forEach(timeoutMs =>
      timer :=
        Some(
          clock.setTimeout(
            ~label="effect timeout",
            () =>
              if !isSettled.contents {
                stats->EffectState.recordTimeout
                settle(
                  Error(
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
    )
    let running = try run() catch {
    | exn => Promise.reject(exn)
    }
    running
    // A timed-out attempt is still running, so it stays active until it settles.
    ->Promise.finally(() => stats->EffectState.endCall(~startTimerRef=timerRef))
    ->Promise.thenResolve(output => settle(Ok(output)))
    ->Utils.Promise.catchResolve(exn => settle(Error(exn->Utils.prettifyExn)))
    ->ignore
  })

// One run of a read's function.
let runAttempt = (
  ~effect: Internal.effect,
  ~arg: Internal.effectArgs,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~clock: Clock.t,
) => {
  let context = arg.makeContext()
  let effectRun = context->RunScope.effectRunOf
  let timeoutMs = switch effect.mode {
  | ReadWithSpeculativeInput({timeoutMs}) | DurableDeliveryAfterCommit({timeoutMs}) =>
    Some(timeoutMs)
  | DeprecatedReadWithSpeculativeInput => None
  }
  runWithTimeout(~effect, ~timeoutMs, ~stats=inMemTable.stats, ~clock, () =>
    RunScope.enterEffect(context, () => effect.handler({input: arg.input, context}))
  )->Promise.thenResolve(outcome =>
    switch outcome {
    | Ok(_) if effectRun.sawAbort => Failed({exn: PreloadAbort.error, effectRun})
    | Ok(output) =>
      Returned({output, shouldCache: context.cache, usedOutputs: effectRun.usedOutputs})
    | Error(exn) => Failed({exn, effectRun})
    }
  )
}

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
  effectRun
  ->RunScope.effectLogger
  ->Logger.warn(
    `Effect "${effect.name}" ${failureWarning}`,
    ~params={
      "input": input->cutText(~limit=1000),
      "err": exn,
      "attempt": attempt,
      "failingForSeconds": (failingForMs /. 1000.)->Math.floor,
      "retryInMillis": retryInMillis,
      "failedAttemptsNotLogged": failedAttemptsNotLogged,
    },
  )
}

// Runs each argument's call as soon as the rate limit has a slot for it. Those still
// queued when a rollback comes are for blocks it may have taken back, and take none:
// `drop` hears of them.
let rec executeWithRateLimit = (
  ~effectArgs: array<Internal.effectArgs>,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~call: Internal.effectArgs => promise<unit>,
  ~isCurrent: unit => bool,
  ~drop: Internal.effectArgs => unit,
  ~isFromQueue: bool,
) =>
  if isFromQueue && !isCurrent() {
    inMemTable.stats->EffectState.queueDequeued(~count=effectArgs->Array.length)
    effectArgs->Array.forEach(drop)
    Promise.resolve()
  } else {
    let granted = inMemTable->EffectState.takeRateLimitSlots(~wanted=effectArgs->Array.length)
    let promises = effectArgs->Array.slice(~start=0, ~end=granted)->Array.map(call)
    if granted > 0 && isFromQueue {
      inMemTable.stats->EffectState.queueDequeued(~count=granted)
    }
    let queuedArgs = effectArgs->Array.slice(~start=granted)
    if queuedArgs->Utils.Array.notEmpty {
      if !isFromQueue {
        inMemTable.stats->EffectState.queueEnqueued(~count=queuedArgs->Array.length)
      }
      promises
      ->Array.push(
        inMemTable
        ->EffectState.nextRateLimitWindow
        ->Promise.then(() =>
          executeWithRateLimit(
            ~effectArgs=queuedArgs,
            ~inMemTable,
            ~call,
            ~isCurrent,
            ~drop,
            ~isFromQueue=true,
          )
        ),
      )
      ->ignore
    }
    promises->Promise.all->Utils.Promise.ignoreValue
  }

// Whether no rollback came since the call started. What one from before a
// rollback returned may be about blocks that were taken back.
let isCurrent = (loadManager: LoadManager.t, ~hostState) =>
  hostState->HostState.loadManager === loadManager

// The first call of an event for an input makes one attempt: its failure is
// forgiven, and stops the runs waiting on it. That of an early run may be made of
// rows an earlier event is about to change, and never work. A later
// call retries a read until an attempt returns, waiting on the backoff and taking
// a rate-limit slot per attempt.
let rec runCall = (
  arg: Internal.effectArgs,
  ~effect: Internal.effect,
  ~inMemTable: EffectState.effectCacheInMemTable,
  ~loadManager,
  ~hostState,
  ~onOutput,
  ~onError,
  ~failures=0,
  ~firstFailureAt=?,
) => {
  let clock = hostState->HostState.clock
  runAttempt(~effect, ~arg, ~inMemTable, ~clock)->Promise.then(outcome =>
    switch outcome {
    | Returned({output, shouldCache, usedOutputs}) =>
      if loadManager->isCurrent(~hostState) {
        inMemTable->InMemoryStore.setEffectOutput(
          ~chainId=arg.chainId,
          ~block=arg.block,
          ~cacheKey=arg.cacheKey,
          ~output,
          ~shouldCache,
          ~usedOutputs,
        )
      }
      onOutput(~inputKey=arg.cacheKey, ~output)
      Promise.resolve()
    | Failed(_) if arg.makesOneAttempt =>
      // The effect's own error is not kept: the run after it calls again and
      // reports it if it fails there too.
      onError(~inputKey=arg.cacheKey, ~exn=PreloadAbort.error)
      Promise.resolve()
    | Failed({exn, effectRun}) =>
      switch effect.mode {
      | ReadWithSpeculativeInput({backoff}) if hostState->HostState.effectRetries =>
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
        clock
        ->Clock.delay(~label="effect retry", waitMs)
        ->Promise.then(() => {
          executeWithRateLimit(
            ~effectArgs=[arg],
            ~inMemTable,
            // Checked when the slot comes up, which can be a window later.
            ~call=arg =>
              if hostState->HostState.isStopped {
                onError(~inputKey=arg.cacheKey, ~exn)
                Promise.resolve()
              } else {
                arg->runCall(
                  ~effect,
                  ~inMemTable,
                  ~loadManager,
                  ~hostState,
                  ~onOutput,
                  ~onError,
                  ~failures,
                  ~firstFailureAt,
                )
              },
            ~isCurrent=() => loadManager->isCurrent(~hostState),
            ~drop=arg => onError(~inputKey=arg.cacheKey, ~exn=PreloadAbort.error),
            ~isFromQueue=false,
          )
        })
      | ReadWithSpeculativeInput(_)
      | DeprecatedReadWithSpeculativeInput
      | DurableDeliveryAfterCommit(_) =>
        onError(~inputKey=arg.cacheKey, ~exn)
        Promise.resolve()
      }
    }
  )
}

let loadEffect = (
  ~effect: Internal.effect,
  ~effectArgs: Internal.effectArgs,
  ~scope: Internal.chainScope,
  ~hostState,
  ~shouldGroup,
) => {
  let effectName = effect.name
  let loadManager = hostState->HostState.loadManager
  let inMemTable = hostState->InMemoryStore.getEffectInMemTable(~effect, ~scope)
  let table = inMemTable.table
  let tableName = table.tableName
  // The operation key must differ per scope so chain-scoped calls with the same
  // input never dedup across chains. Cross-chain keeps the bare effect name so
  // the storage-load metric stays stable.
  let key = switch scope {
  | CrossChain => `${effectName}.effect`
  | Chain(chainId) => `${effectName}.effect.${chainId->ChainId.toString}`
  }

  let load = async (args, ~onOutput, ~onError) => {
    let idsToLoad = args->Array.map((arg: Internal.effectArgs) => arg.cacheKey)
    let idsFromCache = Utils.Set.make()

    if hostState->HostState.storedEffectCaches->Dict.has(tableName) {
      let storage = hostState->HostState.storage
      let timerRef = hostState->HostState.startStorageLoad(~storage=storage.name, ~operation=key)
      let {outputSchema} = effect.storageMeta

      let dbEntities = try {
        (await storage.loadEffectCacheOrThrow(~table, ~filter=EntityFilter.byIds(idsToLoad)))->(
          Utils.magic: array<unknown> => array<Internal.effectCacheItem>
        )
      } catch {
      | exn =>
        hostState
        ->HostState.loggerForScope(scope)
        ->Logger.warn(
          `Failed to load cache effect cache. The indexer will continue working, but the effect will not be able to use the cache.`,
          ~params={"err": exn->Utils.prettifyExn, "effect": effectName},
        )
        []
      }

      let argByKey = Map.fromArray(args->Array.map(arg => (arg.cacheKey, arg)))
      dbEntities->Array.forEach(dbEntity => {
        try {
          let output = dbEntity.output->S.parseOrThrow(outputSchema)
          idsFromCache->Utils.Set.add(dbEntity.id)->ignore
          if loadManager->isCurrent(~hostState) {
            let {chainId, block, makesOneAttempt}: Internal.effectArgs =
              argByKey->Map.get(dbEntity.id)->Option.getOr(effectArgs)
            inMemTable->InMemoryStore.initEffectOutputFromDb(
              ~chainId,
              ~block=makesOneAttempt ? block : LoadedFromDb,
              ~cacheKey=dbEntity.id,
              ~output,
            )
          }
          onOutput(~inputKey=dbEntity.id, ~output)
        } catch {
        | S.Raised(error) =>
          inMemTable->EffectState.recordInvalidation
          hostState
          ->HostState.loggerForScope(scope)
          ->Logger.trace(
            "Invalidated effect cache",
            ~params={"input": dbEntity.id, "effect": effectName, "err": error->S.Error.message},
          )
        }
      })

      hostState->HostState.endStorageLoad(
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
          ~call=arg =>
            arg->runCall(~effect, ~inMemTable, ~loadManager, ~hostState, ~onOutput, ~onError),
          ~isCurrent=() => loadManager->isCurrent(~hostState),
          ~drop=arg => onError(~inputKey=arg.cacheKey, ~exn=PreloadAbort.error),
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
