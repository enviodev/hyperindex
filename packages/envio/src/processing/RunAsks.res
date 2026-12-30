// What a run asks for, and how it is answered.
//
// The branches of a run that awaits answers, as in `Promise.all`, are to go on in the order they
// would if everything were at hand. So what they ask for is answered in rounds. All that is asked
// for before the first answer is one round, and it is answered at once when all of it is there.

open HandlerRun
open RunState
open RunLog

let abortNow = (loop: t) =>
  switch loop.abort->Null.toOption {
  | Some({reject}) =>
    loop.abort = Null.null
    reject(PreloadAbort.error)
  | None => ()
  }

let makeAbort = (loop: t, run: run) =>
  switch loop.abort->Null.toOption {
  // A handler that tries until it works would never end.
  | _ if run.refusals > maxRefusals => Promise.make((_, _) => ())
  | Some({promise}) => promise
  | None =>
    let {promise, reject} = Utils.Promise.withResolvers()
    promise->Microtasks.ignoreRejection
    let abort = {promise, reject}->Null.make
    loop.abort = abort
    // By then all branches of the run asked for what they need.
    NodeJs.setImmediate(() =>
      if loop.abort === abort {
        loop->abortNow
      }
    )
    promise
  }

let writtenIn = ({writes}: run, cell) =>
  switch writes->Null.toOption {
  | Some(writes) => writes->Map.get(cell)
  | None => None
  }

let write = (run: run, cell, row) =>
  switch run.writes->Null.toOption {
  | Some(writes) => writes->Map.set(cell, row)
  | None =>
    let writes = Map.make()
    writes->Map.set(cell, row)
    run.writes = writes->Null.make
  }

let read = (loop: t, run: run, cell, ~matching: option<array<cell>>=?) => {
  run.readsCount = run.readsCount + 1 + matching->Option.mapOr(0, Array.length)
  if run.status !== Running {
    // The handler ended without it, and Rust was told so.
    ()
  } else if run->isInOrder {
    loop.reads->Array.push(cell)->ignore
  } else if run.kind !== Preload {
    loop->goOnWithEntriesOf(run)
    loop->pushRead(cell, ~matching?)
  }
}

// A run of the event at that position asked for the output. The outputs of the calls its attempt
// made are stored along with it, so they are of use for as long.
let rec noteUse = (call: call, position) =>
  if call.usedAt < position {
    call.usedAt = position
    call.attempt
    ->Null.toOption
    ->Option.forEach(({uses}) => uses->Array.forEach(noteUse(_, position)))
  }

let readOutput = (loop: t, run: run, call) => {
  call->noteUse(run.event.position)
  if run->isInOrder {
    switch run.outputsUsed->Null.toOption {
    | Some(calls) => calls->Array.push(call)->ignore
    | None => run.outputsUsed = [call]->Null.make
    }
  } else if run.status === Running && run.kind !== Preload {
    loop->goOnWithEntriesOf(run)
    loop->pushCall(ReadsOutput, call)
  }
}

let isForOutput = askedFor =>
  switch askedFor {
  | OutputOf(_) => true
  | Cell(_) => false
  }

let isOutput = found =>
  switch found {
  | Outcome(Ok(_)) => true
  | Outcome(Error(_)) | Row(_) | Matching(_) => false
  }

// Answers the lowest round of what the run waits for, if all of it is there. What its branches ask
// for after that belongs to the next round.
let rec answerRound = (loop: t, run: run) => {
  let lacks = isOf =>
    run.asked->Array.some(({askedFor, answered, goesOnWithoutTheOthers}) =>
      answered === None && !goesOnWithoutTheOthers && askedFor->isOf
    )
  let lacksRow = lacks(askedFor => !(askedFor->isForOutput))
  let lacksOutput = lacks(isForOutput)
  // Unless the run still holds rows back for outputs, they don't wait for those: an effect may take
  // long, or never end.
  let mayGo = ({askedFor, answered, goesOnWithoutTheOthers}: asked) =>
    answered !== None &&
      (goesOnWithoutTheOthers ||
      (!lacksRow && !(lacksOutput && (run.holdsForOutputs || askedFor->isForOutput))))
  switch run.asked->Array.find(mayGo) {
  | Some({inRound}) =>
    let isNext = (asked: asked) => asked.inRound === inRound && asked->mayGo
    let {asked} = run
    run.asked = asked->Array.filter(asked => !isNext(asked))
    run.round = Math.Int.max(run.round, inRound + 1)
    asked->Array.forEach(({askedFor, isOwnWrite, answered, answer} as asked) =>
      if isNext(asked) {
        let found = answered->Option.getUnsafe
        switch askedFor {
        | Cell(cell) if !isOwnWrite =>
          switch found {
          | Matching(matching) => loop->read(run, cell, ~matching)
          | Row(_) => loop->read(run, cell)
          | Outcome(_) => ()
          }
        | OutputOf(call) if found->isOutput => loop->readOutput(run, call)
        | Cell(_) | OutputOf(_) => ()
        }
        answer(found)
      }
    )
    loop->answerNextRound(run)
  | None => ()
  }
}

and answerNextRound = (loop: t, run: run) =>
  if !run.isEndOfBurstWatched {
    run.isEndOfBurstWatched = true
    Microtasks.onceOver(() =>
      RunScope.outside(() => {
        run.isEndOfBurstWatched = false
        loop->answerRound(run)
      })
    )
  }

// Handlers may keep a promise outside. This is the run that awaits one, if it isn't `run`, which got
// it. In a test, the promise may even be of an earlier indexer. Then it is awaited as it is.
let otherRunAwaiting = (run: run) =>
  switch RunScope.currentHandlerRun() {
  | Some({status: Running} as other) if other !== run && other.hostState === run.hostState =>
    Some(other)
  | _ => None
  }

type madeAsk = {ofRound: int, asksBefore: int}

let makeAsk = (run: run) => {
  if !run.isRoundOpen {
    run.isRoundOpen = true
    Microtasks.resolved
    ->Promise.thenResolve(() => {
      run.isRoundOpen = false
      run.round = run.round + 1
    })
    ->ignore
  }
  let {round, asksMade} = run
  run.asksMade = asksMade + 1
  {ofRound: round, asksBefore: asksMade}
}

let waitFor = (
  loop: t,
  run: run,
  askedFor: askedFor,
  ~ask as {ofRound: inRound, asksBefore}: madeAsk=run->makeAsk,
  ~isOwnWrite,
  ~answered,
  ~answer,
) => {
  if !run.isEndOfBurstWatched && loop.current->Null.toOption !== Some(run) {
    run.holdsForOutputs = false
  }
  let goesOnWithoutTheOthers = run.event.isStuck && askedFor->isForOutput
  let asked: asked = {
    askedFor,
    inRound,
    asksBefore,
    isOwnWrite,
    toldInHandOver: loop.handOvers,
    answered,
    answer,
    goesOnWithoutTheOthers,
  }
  run.asked = switch run.asked->Array.findIndex(other => other.asksBefore > asksBefore) {
  | -1 => run.asked->Array.concat([asked])
  | later => run.asked->Array.toSpliced(~start=later, ~remove=0, ~insert=[asked])
  }
  loop->answerNextRound(run)
}

let noteWait = (run: run) => {
  run.hasWaited = true
  run.event.handler.eventsSinceMiss = 0
}

// Whether other branches of the run wait for something, which has to come first. With `byOutputs`
// that includes outputs that aren't there.
let isHeldUp = ({asked}: run, ~byOutputs) =>
  asked->Array.some(({goesOnWithoutTheOthers, askedFor, answered}) =>
    !goesOnWithoutTheOthers && (byOutputs || answered !== None || !(askedFor->isForOutput))
  )

let toPromise = answer =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => Promise.reject(exn->Utils.prettifyExn)
  }
