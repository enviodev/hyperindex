// The calls of effects that handlers make. If the output is there, the handler gets it at once.
// Otherwise Rust hears of the call, and the run is aborted or waits.

open HandlerRun
open RunState
open RunLog
open RunAsks
open RunResults
open RunLoop

let callsOf = (loop: t, outputs: EffectState.effectOutputs) =>
  loop.callsOf->Utils.Map.getOrAdd(outputs, () => {
    let {effect, table} = outputs
    let effectNumber = loop.effects->Array.length
    loop.effects->Array.push(outputs)->ignore
    let {hostState} = loop.runtime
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
  let outputs = loop.runtime.hostState->HostState.effectState->EffectState.getTable(~effect, ~scope)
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
      isLeftByStored: false,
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

let outcomeFor = (call, {event: {failedCalls}, kind}: run) =>
  if call.hasOutput {
    Some(Ok(call.output))
  } else if kind === Preload {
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

// Aborts a preload run once an effect it waits for failed. Another attempt may come of the input of
// the run that counts, which can be another one.
let abortPreload = (loop: t, run) => {
  loop->recordSeconds(run)
  run->leaveBehind(Aborted)
  loop->wake(~turn)
}

let hasFailedEarly = ({error, attempt}) =>
  error !== None && attempt->Null.toOption->Option.mapOr(false, ({isOver}) => isOver)

let whenLate = call =>
  switch call.late->Null.toOption {
  // This gives the handler the microtask it takes to await the result. Then the run waits for the
  // outputs it asked for before this one, too.
  | _ if call.hasOutput =>
    Promise.make((resolve, _) => Microtasks.onceOver(() => resolve(call.output)))
  | Some({awaitedLate}) => awaitedLate
  | None =>
    let {promise, resolve, reject} = Utils.Promise.withResolvers()
    call.late = {awaitedLate: promise, giveLate: resolve, refuseLate: reject}->Null.make
    promise
  }

// What `then` with one callback returns for an output. The callback runs once the output came, and
// the run doesn't wait for that. If the handler awaits the result before then, the run waits for
// the output like for any other, by calling `awaited`.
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
  call->noteUse(run.event.position)
  switch call->outcomeFor(run) {
  | _ if run.status !== Running => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some(outcome) if !run.lacksOutput && !(run->isHeldUp(~byOutputs=true)) =>
    loop->giveOutcome(run, call, outcome)
  | outcome =>
    if outcome === None {
      run.lacksOutput = true
      loop->noteWait(run)
      run->onStored(() => call.isLeftByStored = true)
      loop->tellWhoAsks(run)
      loop->pushCall(Calls, call)
    }
    let ask = run->makeAsk
    // The run only waits once it awaits the output. If another run awaits it, that one asks for
    // itself.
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
      switch RunScope.currentHandlerRun() {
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
  | None if run.kind === Preload && call->hasFailedEarly =>
    loop->abortPreload(run)
    loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some(outcome) if !(run->isHeldUp(~byOutputs=true)) => loop->giveOutcome(run, call, outcome)
  | outcome =>
    if outcome === None {
      loop->tellWhoAsks(run)
      loop->pushCall(AsksForOutput, call)
    }
    if run->awaitsAnswers {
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
    ->Microtasks.settle(output => recorded->HostState.setEffectCallOutput(output), _ => ())
  }

// For the test indexer, which reports the calls of effects: notes the call with its output, to be
// told if the run counts.
let record = (loop: t, run: run, effect: Internal.effect, input) =>
  loop.runtime.hostState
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
  let {hostState} = loop.runtime
  let {subject} = run.event
  let chainId = subject->chainIdOf
  let recorded = loop->record(run, effect, input)
  switch effect.mode {
  | DurableDeliveryAfterCommit(_) =>
    hostState->EffectContext.callDelivery(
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
    let scope = hostState->EffectContext.scopeOf(effect, ~caller=None, ~chainId)
    let called = loop->callOf(effect, input, ~scope, ~calledFor=subject)
    recorded->Option.forEach(recorded => run->onStored(() => recorded->setOutputOnceThere(called)))
    loop->askOutput(run, called, ~askFor=asker => loop->call(asker, effect, input))
  }
}
