// What a run asks for, and how it is answered.
//
// Branches of a run that awaits answers go on in the order they would with everything at hand:
// in rounds, each once all of it is there.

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
  // One that tries until it works would never end.
  | _ if run.refusals > maxRefusals => Promise.make((_, _) => ())
  | Some({promise}) => promise
  | None =>
    let {promise, reject} = Utils.Promise.withResolvers()
    promise->Microtasks.ignoreRejection
    let abort = {promise, reject}->Null.make
    loop.abort = abort
    // All its branches asked for what they need before the event loop turns.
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
  if run.isInOrder {
    loop.reads->Array.push(cell)->ignore
  } else if !run.isPreload {
    loop->goOnTellingOf(run)
    loop->pushRead(cell, ~matching?)
  }
}

// A run of the event at that position asked for the output. Those it is made of are stored
// along with it, so they are of use for as long.
let rec noteUse = (call: call, position) =>
  if call.usedAt < position {
    call.usedAt = position
    call.attempt
    ->Null.toOption
    ->Option.forEach(({uses}) => uses->Array.forEach(noteUse(_, position)))
  }

let readOutput = (loop: t, run: run, call) => {
  call->noteUse(run.event.position)
  if run.isInOrder {
    switch run.outputsUsed->Null.toOption {
    | Some(calls) => calls->Array.push(call)->ignore
    | None => run.outputsUsed = [call]->Null.make
    }
  } else if !run.isPreload {
    loop->goOnTellingOf(run)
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

// Answers what the run asked for first, once all it waits for is there. What its branches ask
// for then belongs to the next round.
let rec answerRound = (loop: t, run: run) => {
  let lacks = isOf =>
    run.asked->Array.some(({askedFor, answered, isAlone}) =>
      answered === None && !isAlone && askedFor->isOf
    )
  let lacksRow = lacks(askedFor => !(askedFor->isForOutput))
  let lacksOutput = lacks(isForOutput)
  // Rows wait for no effect: it may take long, or never end.
  let mayGo = ({askedFor, answered, isAlone}: asked) =>
    answered !== None &&
      (isAlone || (!lacksRow && !(lacksOutput && (run.holdsForOutputs || askedFor->isForOutput))))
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
  if !run.isBurstWatched {
    run.isBurstWatched = true
    Microtasks.onceOver(() =>
      RunScope.outside(() => {
        run.isBurstWatched = false
        loop->answerRound(run)
      })
    )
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
  if !run.isBurstWatched && loop.current->Null.toOption !== Some(run) {
    run.holdsForOutputs = false
  }
  let isAlone = run.event.isStuck && askedFor->isForOutput
  let asked: asked = {
    askedFor,
    inRound,
    asksBefore,
    isOwnWrite,
    askedIn: loop.handOvers,
    answered,
    answer,
    isAlone,
  }
  run.asked = switch run.asked->Array.findIndex(other => other.asksBefore > asksBefore) {
  | -1 => run.asked->Array.concat([asked])
  | later => run.asked->Array.toSpliced(~start=later, ~remove=0, ~insert=[asked])
  }
  loop->answerNextRound(run)
}

// The event may need a preload run to have it at hand.
let noteWait = (run: run) => {
  run.hasWaited = true
  run.event.handler.eventsSinceMiss = 0
}

// What other branches of the run wait for comes first.
let isHeldUp = ({asked}: run, ~byOutputs) =>
  asked->Array.some(({isAlone, askedFor, answered}) =>
    !isAlone && (byOutputs || answered !== None || !(askedFor->isForOutput))
  )

let toPromise = answer =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => Promise.reject(exn->Utils.prettifyExn)
  }
