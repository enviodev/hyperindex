// What a run asks for that isn't at hand, and how it goes on.
//
// A run that waits can't be told from one that finds everything at hand by the order its
// parallel branches go on in. So once something is missing, whatever its other branches
// ask for meanwhile is held up as well, and they are answered in the order they asked.

open HandlerRun

type deferred = {promise: promise<unknown>, resolve: unknown => unit, reject: exn => unit}
@val @scope("Promise") external withResolvers: unit => deferred = "withResolvers"

@send
external onSettled: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"
let ignoreRejection = promise => promise->onSettled(ignore, ignore)->ignore
// Hands over an error as it is, for a handler to get the effect's own.
let settle = (promise, onValue, onError) => promise->onSettled(onValue, onError)->ignore

@module("node:process")
external onMicrotasksOver: (unit => unit) => unit = "nextTick"
let resolved = Promise.resolve()

// A rejection nobody handles exits the indexer, so one is left alone only in the run that
// counts.
let rejection = (run: run, exn: exn): promise<'a> => {
  let promise = Promise.reject(exn->Utils.prettifyExn)
  if !run.isAtTurn {
    run.mayCount = false
  }
  if !run.mayCount {
    promise->ignoreRejection
  }
  promise
}

let toPromise = (run: run, answer: result<unknown, exn>) =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => run->rejection(exn)
  }

let hold = (wait: wait) =>
  if !wait.holdsRun && !wait.isAnsweredAlone {
    wait.holdsRun = true
    wait.run.missing = wait.run.missing + 1
  }

let noteMiss = (rows: HandlerRows.t, run: run) => {
  run.hasMissed = true
  run.event.handler.eventsSinceMiss = 0
  if !run.countsAnyway {
    run.mayCount = false
  }
  if !run.isGoWatched {
    run.isGoWatched = true
    rows.listener.goStarted(run)
  }
}

let stopsAtMisses = (run: run) => !run.isAtTurn && !run.waitsForAnswers

// The answer to whoever awaits what a run asked for: a run that awaits a promise another
// one was given, such as one kept in a map outside the handler, asks for itself.
let answerTo = (rows: HandlerRows.t, wait: wait, takesError) =>
  switch RunScope.currentHandlerRun() {
  | Some(asker) if asker !== wait.run =>
    switch asker.status {
    | StoppedAtMiss => PreloadAbort.rejected
    | _ => wait.askFor(asker)
    }
  | _ =>
    switch wait.what {
    | OutputOf({outcome: None}) =>
      wait->hold
      if !takesError {
        wait.takesNoError = true
      } else if wait.run.status === Running && wait.run->stopsAtMisses {
        rows->noteMiss(wait.run)
        wait.run.isStopping = true
      }
    | _ => ()
    }
    wait.promise
  }

let toLazy = (rows: HandlerRows.t, wait: wait) =>
  LazyPromise.make(~ask=wait, ~answer=(wait, takesError) => rows->answerTo(wait, takesError))

// The run doesn't get what it asks for: another run that awaits it does.
let refuse = (rows: HandlerRows.t, run: run, ~askFor) =>
  rows->toLazy({
    run,
    round: 0,
    what: OutputOf({outcome: Some(Error(PreloadAbort.error))}),
    askFor,
    promise: PreloadAbort.rejected,
    resolve: ignore,
    reject: ignore,
    holdsRun: false,
    isAnsweredAlone: true,
    takesNoError: false,
  })

// The run is to stop: it hears nothing of what it asks for from here on, but still gets
// what is at hand until it asked for all it can.
let stopAt = (rows: HandlerRows.t, run: run, ~askFor) => {
  rows->noteMiss(run)
  run.isStopping = true
  rows->refuse(run, ~askFor)
}

let waitFor = (rows: HandlerRows.t, run: run, ~what, ~askFor) => {
  if !run.isRoundOpen {
    run.isRoundOpen = true
    resolved
    ->Promise.thenResolve(() => {
      run.isRoundOpen = false
      run.round = run.round + 1
    })
    ->ignore
    if !run.isGoWatched {
      run.isGoWatched = true
      rows.listener.goStarted(run)
    }
  }
  let {promise, resolve, reject} = withResolvers()
  let wait = {
    run,
    round: run.round,
    what,
    askFor,
    promise,
    resolve,
    reject,
    holdsRun: false,
    isAnsweredAlone: switch what {
    | OutputOf(_) => !run.holdsForEffects
    | RowOf(_) | RowsOf(_) => false
    },
    takesNoError: false,
  }
  if !wait.isAnsweredAlone {
    switch run.waits->Null.toOption {
    // What its branches further on asked for may be there already.
    | Some(waits) if (waits->Array.getUnsafe(waits->Array.length - 1)).round > wait.round =>
      waits->Array.splice(
        ~start=waits->Array.findIndex(({round}) => round > wait.round),
        ~remove=0,
        ~insert=[wait],
      )
    | _ => run.waits = run.waits->push(wait)
    }
  }
  wait
}

let isHeldUp = (run: run) => run.waits !== Null.null

let answerWith = (wait: wait, answer: result<unknown, exn>) =>
  switch answer {
  | Ok(value) => wait.resolve(value)
  | Error(exn) =>
    if !wait.run.mayCount {
      wait.promise->ignoreRejection
    }
    wait.reject(exn)
  }

let answer = (rows: HandlerRows.t, {run, what} as wait: wait) =>
  switch what {
  | RowOf({cell, written, answer}) =>
    let created = switch run.created->Null.toOption {
    | Some(created) => created->Map.get(cell)
    | None => None
    }
    let row = switch (written, created) {
    | (Some(_), _) => written
    | (None, Some(_)) => created
    | (None, None) => rows->HandlerRows.see(run, cell)
    }
    wait->answerWith(
      switch row {
      | Some(row) => answer(row)
      | None => Error(PreloadAbort.error)
      },
    )
  | RowsOf({answer, written}) =>
    wait.resolve(
      rows
      ->HandlerRows.rowsOf(run, answer, ~written)
      ->(Utils.magic: array<Internal.entity> => unknown),
    )
  | OutputOf({outcome: Some(outcome)}) => wait->answerWith(outcome)
  | OutputOf({outcome: None}) => wait.isAnsweredAlone = true
  }

// Answers all the run asked for at once, now that it is there. What its branches ask for
// then belongs to the next round.
let answerRound = (rows: HandlerRows.t, run: run) =>
  switch run.waits->Null.toOption {
  | None => ()
  | Some(waits) =>
    let {round} = waits->Array.getUnsafe(0)
    let later = waits->Array.filter(wait => wait.round > round)
    run.waits = later->Utils.Array.isEmpty ? Null.null : later->Null.make
    run.round = round + 1
    run.isReady = false
    waits->Array.forEach(wait =>
      if wait.round === round {
        rows->answer(wait)
      }
    )
  }

// What the run still waits for fails it, for its branches to be over as well.
let rejectWaits = (run: run, ~but: wait => bool) => {
  let {waits} = run
  run.waits = Null.null
  waits->forEach(wait =>
    if wait->but {
      wait.isAnsweredAlone = true
    } else {
      wait.promise->ignoreRejection
      wait.reject(PreloadAbort.error)
    }
  )
}

let stop = (run: run) => {
  run.status = StoppedAtMiss
  run->rejectWaits(~but=({takesNoError}) => takesNoError)
}

// The effect call the run waits for is over.
let landOutput = (rows: HandlerRows.t, {run, what} as wait: wait, outcome) => {
  switch what {
  | OutputOf(output) => output.outcome = Some(outcome)
  | RowOf(_) | RowsOf(_) => ()
  }
  if wait.holdsRun {
    wait.holdsRun = false
    run.missing = run.missing - 1
    if run.missing === 0 {
      rows.listener.completed(run)
    }
  }
  if wait.isAnsweredAlone {
    rows->answer(wait)
  }
}

// The effects the run awaits hold up its other branches no longer.
let stopWaitingForEffects = (run: run) =>
  run.waits->forEach(wait =>
    switch wait.what {
    | OutputOf({outcome: None}) if wait.holdsRun =>
      wait.holdsRun = false
      run.missing = run.missing - 1
    | _ => ()
    }
  )

// Nor do those it calls from here on: they may never end.
let goOnWithoutEffects = (run: run) => {
  run.holdsForEffects = false
  run->stopWaitingForEffects
}

// Storage refused what the run at its turn waits for.
let failReads = (run: run, exn) => {
  let {waits} = run
  run.waits = Null.null
  run.missing = run.missing - run.missingRows
  run.missingRows = 0
  waits->forEach(wait =>
    switch wait.what {
    | OutputOf(_) => run.waits = run.waits->push(wait)
    | RowOf(_) | RowsOf(_) => wait->answerWith(Error(exn))
    }
  )
}

let wantRow = (rows: HandlerRows.t, run: run, cell) => {
  run.missing = run.missing + 1
  run.missingRows = run.missingRows + 1
  rows->HandlerRows.want(run, cell)
}

// The row of the cell, as `answer` makes it what the run asked for. `askFor` does the same
// for another run.
let askRow = (
  rows: HandlerRows.t,
  run: run,
  cell,
  ~answer: row => result<unknown, exn>,
  ~askFor,
) => {
  let written = run->writtenIn(cell)
  let find = () =>
    switch rows->HandlerRows.see(run, cell) {
    | None if rows->HandlerRows.findInRust(cell) => rows->HandlerRows.see(run, cell)
    | row => row
    }
  switch written === None ? find() : written {
  | exception exn => run->rejection(exn)
  | Some(row) if run.status !== Running || run.isStopping || !(run->isHeldUp) =>
    run->toPromise(answer(row))
  // Left behind by a run that is over: nobody has it brought.
  | None if run.status !== Running => rows->refuse(run, ~askFor)
  | None if run->stopsAtMisses =>
    rows->wantRow(run, cell)
    rows->stopAt(run, ~askFor)
  | row =>
    if row === None {
      rows->noteMiss(run)
      rows->wantRow(run, cell)
    }
    rows->toLazy(rows->waitFor(run, ~what=RowOf({cell, written, answer}), ~askFor))
  }
}

// The rows a filter matches.
let askRows = (rows: HandlerRows.t, run: run, answer: answer, ~askFor) => {
  let isKnown = answer.state === Known
  if isKnown && (run.status !== Running || run.isStopping || !(run->isHeldUp)) {
    rows
    ->HandlerRows.rowsOf(run, answer, ~written=run.writes)
    ->(Utils.magic: array<Internal.entity> => unknown)
    ->Promise.resolve
  } else if run.status !== Running {
    rows->refuse(run, ~askFor)
  } else {
    if !isKnown {
      rows->noteMiss(run)
      run.missing = run.missing + 1
      run.missingRows = run.missingRows + 1
      rows->HandlerRows.wantAnswer(run, answer)
    }
    if !isKnown && run->stopsAtMisses {
      rows->stopAt(run, ~askFor)
    } else {
      let written = run.writes->copyWrites
      rows->toLazy(rows->waitFor(run, ~what=RowsOf({answer, written}), ~askFor))
    }
  }
}

// Creates the row a `getOrCreate` found missing. What the run wrote of it since it asked
// comes after.
let create = (rows: HandlerRows.t, run: run, cell, entity: Internal.entity) => {
  if run.hasMissed {
    let created = switch run.created->Null.toOption {
    | Some(created) => created
    | None =>
      let created = Map.make()
      run.created = created->Null.make
      created
    }
    created->Map.set(cell, entity->Null.make)
  }
  switch run.status {
  | Running | Done if run->writtenIn(cell) === None =>
    rows->HandlerRows.write(run, cell, entity->Null.make)
  | _ => ()
  }
}

// An event calls effects in one early run only, since each later one may call with another
// input: another early run does where nothing it read may change any more.
let mayCallEffect = (rows: HandlerRows.t, run: run) => {
  let {event} = run
  if run.isAtTurn {
    true
  } else {
    let isAllowed = switch event.calledBy->Null.toOption {
    | None => true
    | Some(by) =>
      by === run ||
        (rows.walked->Null.toOption === Some(run) && !(rows->HandlerRows.isUnsettled(run, ~by=1)))
    }
    if isAllowed {
      event.calledBy = run->Null.make
      rows.hasCalledEffects = true
    } else {
      run.isCallWithheld = true
    }
    isAllowed
  }
}
