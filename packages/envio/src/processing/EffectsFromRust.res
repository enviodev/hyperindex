// Makes the calls of effects that Rust decides on (`cli/src/engine/run_effects.rs`), and tells Rust
// what became of them. Rust also decides who hears of a failure and which outputs are stored.

open HandlerRun
open RunState
open RunResults
open RunAsks
open RunLoop
open EffectCalls

// As `EndOfCall` in Rust, where a test compares them.
type endOfCall =
  | @as(0) ReturnedToBeStored
  | @as(1) Returned
  | @as(2) Failed
  | @as(3) Aborted
  | @as(4) IsStored
  | @as(5) IsNotStored

// Many calls end at about the same time, so Rust hears of them together.
let wakeOnceAllAreOver = (loop: t) =>
  if loop.isIdle && !loop.isWakeAsked {
    loop.isWakeAsked = true
    NodeJs.setImmediate(() => {
      loop.isWakeAsked = false
      loop->wake(~turn)
    })
  }

let tellCallIsOver = (loop: t, {callNumber}, end: endOfCall, ~attempt=0, ~uses=[]) => {
  loop.callsOver->Array.pushMany([callNumber, attempt, (end :> int), uses->Array.length])
  loop.callsOver->Array.pushMany(uses->Array.map(({callNumber}) => callNumber))
  loop->wakeOnceAllAreOver
}

let answerAwaitingRuns = (loop: t, call, ~isTold=_ => true, found) =>
  loop
  ->awaitingRuns
  ->Array.forEach(run =>
    if run->isTold {
      let isAnyAnswered = ref(false)
      run.asked->Array.forEach(asked =>
        switch asked.askedFor {
        | OutputOf(other) if other === call && asked.answered === None =>
          asked.answered = Some(found)
          isAnyAnswered := true
        | OutputOf(_) | Cell(_) => ()
        }
      )
      if isAnyAnswered.contents {
        loop->answerNextRound(run)
      }
    }
  )

let abortPreloads = (loop: t, call) =>
  loop
  ->awaitingRuns
  ->Array.forEach(({kind, asked} as run) =>
    if (
      kind === Preload &&
        asked->Array.some(({askedFor}) =>
          switch askedFor {
          | OutputOf(other) => other === call
          | Cell(_) => false
          }
        )
    ) {
      loop->abortPreload(run)
    }
  )

let takeOutput = (loop: t, call, output) => {
  call.hasOutput = true
  call.output = output
  call.error = None
  let {awaitedBy} = call
  call.awaitedBy = []
  awaitedBy->Array.forEach(({give}) => give(output))
  call.late->Null.toOption->Option.forEach(late => late.giveLate(output))
  call.late = Null.null
  loop->answerAwaitingRuns(call, Outcome(Ok(output)))
}

let rec makeAttempt = (loop: t, call, number) => {
  let {outputs: {effect, scope, stats}, input, calledFor} = call
  let effectRun: RunScope.effectRun = {
    makeLogger: () => loop.runtime.hostState->loggerFor(calledFor),
    effectName: effect.name,
    sawAbort: false,
  }
  let attempt = {number, ofCall: call, effectRun, uses: [], isOver: false}
  call.attempt = attempt->Null.make
  let context = EffectContext.makeEffectContext(
    ~chainId=scope->Internal.chainScopeChainId,
    ~effectName=effect.name,
    ~defaultShouldCache=effect.defaultShouldCache,
    ~callEffect=(child, input) => loop->callFromEffect(attempt, child, input),
  )
  context->RunScope.attachEffectRun(effectRun)
  let startTimerRef = stats->EffectState.startCall
  let running = try RunScope.enterEffect(context, () => effect.handler({input, context})) catch {
  | exn => Promise.reject(exn)
  }
  // One that timed out is still running, so it stays active until it settles.
  let settle = outcome => {
    stats->EffectState.endCall(~startTimerRef)
    if !attempt.isOver {
      attempt.isOver = true
      let end = switch outcome {
      | Ok(_) if effectRun.sawAbort =>
        call.error = Some(PreloadAbort.error)
        loop->abortPreloads(call)
        Aborted
      | Ok(output) =>
        loop->takeOutput(call, output)
        context.cache ? ReturnedToBeStored : Returned
      | Error(exn) =>
        call.error = Some(exn)
        loop->abortPreloads(call)
        effectRun.sawAbort ? Aborted : Failed
      }
      loop->tellCallIsOver(call, end, ~attempt=number, ~uses=attempt.uses)
    }
  }
  running->Microtasks.settle(
    output => settle(Ok(output)),
    exn => settle(Error(exn->Utils.prettifyExn)),
  )
}

// Unlike a handler, an effect that calls another really awaits it.
and callFromEffect = (loop: t, {ofCall, uses} as attempt, effect: Internal.effect, input) => {
  let {hostState} = loop.runtime
  let {calledFor} = ofCall
  let caller = Some(ofCall.outputs.effect)
  let chainId = calledFor->chainIdOf
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) =>
    hostState->EffectContext.callDelivery(
      ~chainId,
      ~block=calledFor->blockOf,
      ~isRollbackBoundary=false,
      ~onStored=_ => (),
      ~caller,
      effect,
      input,
    )
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    let scope = hostState->EffectContext.scopeOf(effect, ~caller, ~chainId)
    let call = loop->callOf(effect, input, ~scope, ~calledFor)
    call->noteUse(ofCall.usedAt)
    uses->Array.push(call)->ignore
    if call.hasOutput {
      Promise.resolve(call.output)
    } else {
      Promise.make((resolve, reject) => {
        call.awaitedBy->Array.push({waits: attempt, give: resolve, refuse: reject})->ignore
        loop.awaitedOutputs->Array.pushMany([ofCall.callNumber, call.callNumber])
        loop->wake(~turn)
      })
    }
  }
}

let readStored = async (loop: t, outputs, calls: array<call>) => {
  let found = Map.make()
  await loop.runtime.hostState->EffectCache.readStored(
    outputs,
    calls->Array.map(({cacheKey}) => cacheKey),
    ~onOutput=(cacheKey, output) => found->Map.set(cacheKey, output),
  )
  calls->Array.forEach(call =>
    // After a rollback the call is another one.
    if loop.callsByNumber->Map.get(call.callNumber) === Some(call) {
      // An output may be undefined.
      if found->Map.has(call.cacheKey) {
        call.isStored = true
        loop->takeOutput(call, found->Map.get(call.cacheKey)->(Utils.magic: option<'a> => 'a))
        loop->tellCallIsOver(call, IsStored)
      } else {
        loop->tellCallIsOver(call, IsNotStored)
      }
    }
  )
}

let forEachCall = (loop: t, numbers: Uint32Array.t, f) =>
  numbers->TypedArray.forEach(number => loop.callsByNumber->Map.get(number)->Option.forEach(f))

// `numbers` has `fields` numbers for each entry, the first of which names a call. Calls from before
// a rollback are gone, so entries for those are skipped.
let forEachCallOf = (loop: t, numbers: Uint32Array.t, ~fields, f) =>
  for at in 0 to numbers->TypedArray.length / fields - 1 {
    let field = field => numbers->TypedArray.get(at * fields + field)->Option.getUnsafe
    loop.callsByNumber->Map.get(field(0))->Option.forEach(call => f(call, field))
  }

let timeOut = (loop: t, call: call, number) =>
  switch call.attempt->Null.toOption {
  | Some(attempt) if attempt.number === number && !attempt.isOver =>
    attempt.isOver = true
    let {effect, stats} = call.outputs
    stats->EffectState.recordTimeout
    switch effect.mode {
    | ReadWithSpeculativeInput({timeoutMs}) =>
      call.error = Some(EffectAttempt.timeoutError(~effect, ~timeoutMs))
      loop->abortPreloads(call)
    | DeprecatedReadWithSpeculativeInput | DurableDeliveryAfterCommit(_) => ()
    }
  | _ => ()
  }

let warnOfRetry = (loop: t, {call: number, failures, failingForMs, waitMs}: Runtime.retriedCall) =>
  switch loop.callsByNumber->Map.get(number) {
  | Some({error: Some(exn), attempt, outputs: {effect, stats}, input, cacheKey}) =>
    switch (stats->EffectState.recordRetriedFailure, attempt->Null.toOption) {
    | (Some(failedAttemptsNotLogged), Some({effectRun})) =>
      EffectAttempt.warnFailure(
        ~effect,
        ~input,
        ~cacheKey,
        ~exn,
        ~effectRun,
        ~attempt=failures,
        ~failingForMs,
        ~retryInMillis=waitMs,
        ~failedAttemptsNotLogged,
      )
    | _ => ()
    }
  | _ => ()
  }

let failForCaller = (call, ~caller, ~isAbort) => {
  let (told, others) =
    call.awaitedBy->Belt.Array.partition(({waits: {ofCall}}) => ofCall.callNumber === caller)
  call.awaitedBy = others
  told->Array.forEach(({waits: attempt, refuse}) =>
    if !attempt.isOver {
      if isAbort {
        attempt.effectRun.sawAbort = true
      }
      refuse(isAbort ? PreloadAbort.error : call.error->Option.getOr(PreloadAbort.error))
    }
  )
}

let failForFront = (loop: t, call) =>
  switch (loop.events->Array.get(0), call.error) {
  | (Some(event), Some(exn)) =>
    let failedCalls = switch event.failedCalls->Null.toOption {
    | Some(failedCalls) => failedCalls
    | None =>
      let failedCalls = Map.make()
      event.failedCalls = failedCalls->Null.make
      failedCalls
    }
    failedCalls->Map.set(call, exn)
    loop->answerAwaitingRuns(
      call,
      ~isTold=run => run.kind !== Preload && run.event === event,
      Outcome(Error(exn)),
    )
  | _ => ()
  }

let store = (call, lastStored: option<HandlerRun.subject>) => {
  let {cacheKey, output, outputs} = call
  outputs.itemsToStore->Map.set(cacheKey, {id: cacheKey, output})
  call.isStored = true
  call.storedAt = lastStored->Option.map(subject => (subject->chainIdOf, subject->blockOf))
}

// Lets go of the output, unless something uses it, or storage doesn't have it yet for the next one
// that asks.
let letGoOf = (loop: t, call) => {
  let isWritten = switch call.storedAt {
  | Some((chainId, block)) =>
    loop.runtime.hostState
    ->HostState.writtenBlocks
    ->WrittenBlocks.includes(~chainId, ~block)
  | None => true
  }
  if isWritten && call.usedAt < loop.front && call.awaitedBy->Utils.Array.isEmpty {
    let {byKey} = loop->callsOf(call.outputs)

    // Since a rollback another call may stand for that input.
    if byKey->Map.get(call.cacheKey) === Some(call) {
      byKey->Map.delete(call.cacheKey)->ignore
    }
    loop.callsByNumber->Map.delete(call.callNumber)->ignore
    loop.outputsLetGoOf->Array.push(call.callNumber)->ignore
  }
}

// `lastStored` is the last event stored with this message. `isCurrent` tells whether nothing
// started over since Rust sent it.
let receive = (
  loop: t,
  {
    reads,
    calls,
    timedOut,
    retried,
    failedForCallers,
    failedForFront,
    failedForStored,
    toStore,
    toLetGoOf,
    waitingForLimits,
  }: Runtime.effectsToDo,
  ~lastStored,
  ~isCurrent,
) => {
  loop->forEachCallOf(timedOut, ~fields=2, (call, field) => loop->timeOut(call, field(1)))
  retried->Array.forEach(retried => loop->warnOfRetry(retried))
  loop->forEachCallOf(failedForCallers, ~fields=3, (call, field) =>
    call->failForCaller(~caller=field(1), ~isAbort=field(2) === 1)
  )
  if isCurrent {
    loop->forEachCall(failedForFront, call => loop->failForFront(call))
  }
  loop->forEachCall(failedForStored, call => {
    let error = call.error->Option.getOr(PreloadAbort.error)
    switch call.late->Null.toOption {
    | Some(late) => late.refuseLate(error)
    // The handler did nothing with the promise, so nobody handles this rejection. It stops the
    // indexer, as it does for a promise of the user's own.
    | None => RunScope.outside(() => Promise.reject(error)->ignore)
    }
    call.late = Null.null
  })
  loop->forEachCall(toStore, call => call->store(lastStored))
  loop->forEachCall(toLetGoOf, call => loop->letGoOf(call))
  waitingForLimits->Array.forEach(({effect, calls, waitedMs}) =>
    (loop.effects->Array.getUnsafe(effect)).stats->EffectState.setQueue(
      ~count=calls,
      ~waitSeconds=waitedMs /. 1000.,
    )
  )
  let toRead = Map.make()
  loop->forEachCall(reads, call =>
    toRead->Utils.Map.getOrAdd(call.outputs, () => [])->Array.push(call)->ignore
  )
  toRead->Map.forEachWithKey((calls, outputs) => loop->readStored(outputs, calls)->Promise.ignore)
  loop->forEachCallOf(calls, ~fields=2, (call, field) =>
    // An attempt that timed out may have returned the output since.
    if !call.hasOutput {
      loop->makeAttempt(call, field(1))
    }
  )
}
