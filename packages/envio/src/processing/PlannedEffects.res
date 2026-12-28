// The calls of effects of the runs Rust plans (`cli/src/engine/run_effects.rs`). Rust tells
// which to make and when, and what becomes of their outputs. Here are the outputs, by input,
// and the effects' functions that run.

open PlannedRun
open PlannedLoop
open RunLog
open PlannedRuns

let callsOf = (loop: t, outputs: EffectState.effectCacheInMemTable) =>
  loop.callsOf->Utils.Map.getOrAdd(outputs, () => {
    let {effect, table} = outputs
    let effectNumber = loop.effects->Array.length
    loop.effects->Array.push(outputs)->ignore
    let {hostState} = loop.runtime.params
    let hasStoredOutputs = hostState->HostState.storedEffectCaches->Dict.has(table.tableName)
    let rateLimit = effect.rateLimit->Option.map(({callsPerDuration, durationMs}) => {
      Runtime.calls: callsPerDuration,
      perMs: durationMs,
    })
    loop.addedEffects
    ->Array.push(
      switch effect.mode {
      | ReadWithSpeculativeInput({timeoutMs, backoff}) => {
          Runtime.timeoutMs,
          backoff: ?(hostState->HostState.effectRetries ? Some(backoff) : None),
          ?rateLimit,
          hasStoredOutputs,
        }
      | DeprecatedReadWithSpeculativeInput | DurableDeliveryAfterCommit(_) => {
          ?rateLimit,
          hasStoredOutputs,
        }
      },
    )
    ->ignore
    {effectNumber, byKey: Map.make()}
  })

let callOf = (loop: t, effect: Internal.effect, input, ~scope, ~calledFor) => {
  let outputs = loop.runtime.params.hostState->InMemoryStore.getEffectInMemTable(~effect, ~scope)
  let {effectNumber, byKey} = loop->callsOf(outputs)
  let cacheKey = input->S.reverseConvertOrThrow(effect.input)->Utils.Hash.makeOrThrow
  byKey->Utils.Map.getOrAdd(cacheKey, () => {
    let callNumber = loop.nextCall
    loop.nextCall = callNumber + 1
    loop.addedCalls->Array.push(effectNumber)->ignore
    let call = {
      callNumber,
      outputs,
      cacheKey,
      input,
      calledFor,
      hasOutput: false,
      output: %raw(`undefined`),
      isStored: false,
      usedAt: 0.,
      storedAt: None,
      attempt: Null.null,
      error: None,
      awaitedBy: [],
      late: Null.null,
    }
    loop.callsByNumber->Map.set(callNumber, call)
    call
  })
}

// --- What handlers call. ---

let outcomeFor = (call, {event: {failedCalls}, isPreload}: run) =>
  if call.hasOutput {
    Some(Ok(call.output))
  } else if isPreload {
    None
  } else {
    failedCalls
    ->Null.toOption
    ->Option.flatMap(failed => failed->Map.get(call))
    ->Option.map(exn => Error(exn))
  }

let giveOutcome = (loop: t, run: run, call, outcome) => {
  if call.hasOutput {
    loop->readOutput(run, call)
  }
  toPromise(outcome)
}

// A preload run waits for no other attempt: that one may have the input of another run.
let abortPreload = (loop: t, run) => {
  loop->recordSeconds(run)
  run->leaveBehind(Aborted)
  loop->wake(~turn)
}

let hasFailedEarly = ({error, attempt}) =>
  error !== None && attempt->Null.toOption->Option.mapOr(false, ({isOver}) => isOver)

let whenLate = call =>
  switch call.late->Null.toOption {
  // Whoever awaits what comes of it does so in a microtask, and then it has to wait for the
  // outputs called for before.
  | _ if call.hasOutput =>
    Promise.make((resolve, _) => RunWaits.onMicrotasksOver(() => resolve(call.output)))
  | Some({awaitedLate}) => awaitedLate
  | None =>
    let {promise, resolve, reject} = Utils.Promise.withResolvers()
    call.late = {awaitedLate: promise, giveLate: resolve, refuseLate: reject}->Null.make
    promise
  }

// What to give for `then` with one callback, which doesn't tell yet that somebody waits: that
// goes on once the output came. Where what comes of it is awaited before that, the run waits
// with `awaited` like for any other output.
let rec goOnLater = (output: promise<unknown>, ~awaited: unit => option<promise<unknown>>) =>
  {
    "then": onOutput => {
      let isOver = ref(false)
      let goOn = output =>
        if isOver.contents {
          Promise.make((_, _) => ())
        } else {
          isOver := true
          Promise.resolve(onOutput(output))
        }
      let result = output->Promise.then(goOn)
      let awaitResult = () =>
        isOver.contents
          ? None
          : awaited()->Option.map(output => {
              isOver := true
              output->Promise.thenResolve(onOutput)
            })
      LazyPromise.make(~ask=(), ~answer=(_, takesError) =>
        switch takesError ? awaitResult() : None {
        | Some(result) => result
        | None if takesError => result
        | None =>
          result->goOnLater(~awaited=awaitResult)->(Utils.magic: {"then": _} => promise<unknown>)
        }
      )
    },
  }

let rec askOutput = (loop: t, run: run, call, ~askFor): promise<Internal.effectOutput> => {
  call.usedAt = Math.max(call.usedAt, run.event.position)
  switch call->outcomeFor(run) {
  | _ if run.status !== Running => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some(outcome) if !run.lacksOutput && !(run->isHeldUp(~byOutputs=true)) =>
    loop->giveOutcome(run, call, outcome)
  | outcome =>
    if outcome === None {
      run.lacksOutput = true
      run->noteWait
      loop->tellWhoAsks(run)
      loop->pushCall(Calls, call)
    }
    let ask = run->makeAsk
    // A run may go on without: it waits only once it awaits the output. One that awaits what
    // another was given asks for itself.
    let awaited = ref(None)
    let awaitOnce = () =>
      switch awaited.contents {
      | Some(promise) => promise
      | None =>
        let promise = loop->awaitOutput(run, call, ~ask)
        awaited := Some(promise)
        promise
      }
    LazyPromise.make(~ask=run, ~answer=(run, takesError) =>
      switch RunScope.currentPlannedRun() {
      | Some({status: Running} as asker) if asker !== run => askFor(asker)
      | _ if takesError => awaitOnce()
      | _ =>
        call
        ->whenLate
        ->(Utils.magic: promise<Internal.effectOutput> => promise<unknown>)
        ->goOnLater(~awaited=() =>
          run.status === Running
            ? Some(awaitOnce()->(Utils.magic: promise<Internal.effectOutput> => promise<unknown>))
            : None
        )
        ->(Utils.magic: {"then": _} => promise<Internal.effectOutput>)
      }
    )
  }
}

and awaitOutput = (loop: t, run: run, call, ~ask) =>
  switch call->outcomeFor(run) {
  | _ if run.status !== Running => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | None if run.isPreload && call->hasFailedEarly =>
    loop->abortPreload(run)
    loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some(outcome) if !(run->isHeldUp(~byOutputs=true)) => loop->giveOutcome(run, call, outcome)
  | outcome =>
    if outcome === None {
      loop->tellWhoAsks(run)
      loop->pushCall(AsksForOutput, call)
    }
    if run.awaitsAnswers {
      loop->wake(~turn)
      Promise.make((resolve, reject) =>
        loop->waitFor(
          run,
          OutputOf(call),
          ~ask,
          ~isOwnWrite=false,
          ~answered=outcome->Option.map(outcome => Outcome(outcome)),
          ~answer=found =>
            switch found {
            | Outcome(Ok(output)) => resolve(output)
            | Outcome(Error(exn)) => reject(exn)
            | Row(_) | Matching(_) => ()
            },
        )
      )
    } else {
      loop->missed(run)
      loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
    }
  }

let setOutputOnceThere = (recorded, call) =>
  if call.hasOutput {
    recorded->HostState.setEffectCallOutput(call.output)
  } else {
    call
    ->whenLate
    ->RunWaits.settle(output => recorded->HostState.setEffectCallOutput(output), _ => ())
  }

// Notes the call, with its output once there is one, if the run counts.
let record = (loop: t, run: run, effect: Internal.effect, input) =>
  loop.runtime.params.hostState
  ->HostState.effectCallRecorder
  ->Option.map(record => {
    let {subject} = run.event
    let call: HostState.effectCall = {input: input}
    switch subject {
    | Item(item) =>
      run->onStored(() =>
        record(
          ~effectName=effect.name,
          ~chainId=item->Internal.getItemChainId,
          ~blockNumber=item->Internal.getItemBlockNumber,
          call,
        )
      )
    | Rollback(_) => ()
    }
    call
  })

let rec call = (loop: t, run: run, effect: Internal.effect, input) => {
  let {params} = loop.runtime
  let {subject} = run.event
  let chainId = subject->chainIdOf
  let recorded = loop->record(run, effect, input)
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) =>
    params->UserContext.callDelivery(
      ~chainId,
      ~block=subject->blockOf,
      ~isRollbackBoundary=switch subject {
      | Rollback(_) => true
      | Item(_) => false
      },
      ~onStored=queue => run->onStored(queue),
      ~caller=None,
      effect,
      input,
    )
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    let scope = params->UserContext.scopeOf(effect, ~caller=None, ~chainId)
    let called = loop->callOf(effect, input, ~scope, ~calledFor=subject)
    recorded->Option.forEach(recorded => run->onStored(() => recorded->setOutputOnceThere(called)))
    loop->askOutput(run, called, ~askFor=asker => loop->call(asker, effect, input))
  }
}

// --- What Rust has called. ---

// The places of `ENDS_OF_CALLS` in Rust.
type endOfCall =
  | @as(0) ReturnedToBeStored
  | @as(1) Returned
  | @as(2) Failed
  | @as(3) Aborted
  | @as(4) IsStored
  | @as(5) IsNotStored

// Many calls end at once, and Rust is to hear of them in one go.
let wakeOnceAllAreOver = (loop: t) =>
  if loop.isIdle && !loop.isWakeAsked {
    loop.isWakeAsked = true
    NodeJs.setImmediate(() => {
      loop.isWakeAsked = false
      loop->wake(~turn)
    })
  }

let isOver = (loop: t, {callNumber}, end: endOfCall, ~attempt=0, ~uses=[]) => {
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
  ->Array.forEach(({isPreload, asked} as run) =>
    if (
      isPreload &&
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
    makeLogger: () => loop.runtime.params.hostState->loggerFor(calledFor),
    effectName: effect.name,
    isForgiven: false,
    sawAbort: false,
    usedOutputs: [],
  }
  let attempt = {number, ofCall: call, effectRun, uses: [], isOver: false}
  call.attempt = attempt->Null.make
  let context = UserContext.makeEffectContext(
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
      loop->isOver(call, end, ~attempt=number, ~uses=attempt.uses)
    }
  }
  running->RunWaits.settle(
    output => settle(Ok(output)),
    exn => settle(Error(exn->Utils.prettifyExn)),
  )
}

// Alone an effect that calls another really awaits it.
and callFromEffect = (loop: t, {ofCall, uses} as attempt, effect: Internal.effect, input) => {
  let {params} = loop.runtime
  let {calledFor} = ofCall
  let caller = Some(ofCall.outputs.effect)
  let chainId = calledFor->chainIdOf
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) =>
    params->UserContext.callDelivery(
      ~chainId,
      ~block=calledFor->blockOf,
      ~isRollbackBoundary=false,
      ~onStored=_ => (),
      ~caller,
      effect,
      input,
    )
  | ReadWithSpeculativeInput(_) | DeprecatedReadWithSpeculativeInput =>
    let scope = params->UserContext.scopeOf(effect, ~caller, ~chainId)
    let call = loop->callOf(effect, input, ~scope, ~calledFor)
    call.usedAt = Math.max(call.usedAt, ofCall.usedAt)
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
  await loop.runtime.params.hostState->LoadLayer.readStored(
    outputs,
    calls->Array.map(({cacheKey}) => cacheKey),
    ~onOutput=(cacheKey, output) => found->Map.set(cacheKey, output),
  )
  calls->Array.forEach(call =>
    // Unless a rollback came.
    if loop.callsByNumber->Map.get(call.callNumber) === Some(call) {
      // An output may be undefined.
      if found->Map.has(call.cacheKey) {
        call.isStored = true
        loop->takeOutput(call, found->Map.get(call.cacheKey)->(Utils.magic: option<'a> => 'a))
        loop->isOver(call, IsStored)
      } else {
        loop->isOver(call, IsNotStored)
      }
    }
  )
}

let forEachCall = (loop: t, numbers: Uint32Array.t, f) =>
  numbers->TypedArray.forEach(number => loop.callsByNumber->Map.get(number)->Option.forEach(f))

// `fields` numbers each, the first of them a call. One from before a rollback is gone.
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
      call.error = Some(LoadLayer.timeoutError(~effect, ~timeoutMs))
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
      LoadLayer.warnFailure(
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
      ~isTold=run => !run.isPreload && run.event === event,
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

// Once nothing here uses the output any more, and the next one to ask for it can read it.
let letGoOf = (loop: t, call) => {
  let isWritten = switch call.storedAt {
  | Some((chainId, block)) =>
    loop.runtime.params.hostState
    ->HostState.writtenBlocks
    ->WrittenBlocks.includes(~chainId, ~block)
  | None => true
  }
  if isWritten && call.usedAt < loop.front && call.awaitedBy->Utils.Array.isEmpty {
    (loop->callsOf(call.outputs)).byKey->Map.delete(call.cacheKey)->ignore
    loop.callsByNumber->Map.delete(call.callNumber)->ignore
    loop.outputsLetGoOf->Array.push(call.callNumber)->ignore
  }
}

// `lastStored` is the last event stored just now. `isCurrent` is whether nothing started over
// since Rust told.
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
    call.late
    ->Null.toOption
    ->Option.forEach(late => late.refuseLate(call.error->Option.getOr(PreloadAbort.error)))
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
    // It may have come of the attempt that timed out.
    if !call.hasOutput {
      loop->makeAttempt(call, field(1))
    }
  )
}
