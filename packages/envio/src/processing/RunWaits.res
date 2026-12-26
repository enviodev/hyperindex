// What a run asks for that isn't at hand, and how it goes on.
//
// A run that waits can't be told from one that finds everything at hand by the order its
// parallel branches go on in. So once something is missing, whatever its other branches
// ask for meanwhile is held up as well, and they are answered in the order they asked.
//
// A run that was left behind changes nothing any more. But what it keeps outside the
// handler may be awaited by others, such as a promise in a map or a lock. It must not take
// a missing answer for a failure either, and keep a fallback there. So it hears of no error
// that isn't one: it just waits, and goes on once its event is over, when most of what it
// asks for is at hand. It does sooner once some run waits for what isn't of `context`.

open HandlerRun

@send
external onSettled: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"
let ignoreRejection = promise => promise->onSettled(ignore, ignore)->ignore
// Hands over an error as it is, for a handler to get the effect's own.
let settle = (promise, onValue, onError) => promise->onSettled(onValue, onError)->ignore

@module("node:process")
external onMicrotasksOver: (unit => unit) => unit = "nextTick"
let resolved = Promise.resolve()

// An early run may see rows as they never were together, and go over them for ever: along a
// list that leads back to where it began. So past this it waits for its event's turn. More
// than handlers read in one go.
let maxAsksWithoutWait = 10_000
// So many calls of effects that runs left behind didn't make are kept. Past that the oldest
// are made.
let maxWithheldCalls = 10_000

// A rejection nobody handles exits the indexer, so one is left alone only in the run that
// counts.
let rejection = (run: run, exn: exn): promise<'a> => {
  let promise = Promise.reject(exn->Utils.prettifyExn)
  if !run.isAtTurn {
    run->neverStore
  }
  if run->isNeverStored {
    promise->ignoreRejection
  }
  promise
}

let toPromise = (run: run, answer: result<unknown, exn>) =>
  switch answer {
  | Ok(value) => Promise.resolve(value)
  | Error(exn) => run->rejection(exn)
  }

// Has the run's burst looked at once over.
let watchBurst = (rows: HandlerRows.t, run: run) =>
  if !run.isBurstWatched {
    run.isBurstWatched = true
    rows.listener.burstStarted(run)
  }

let noteMiss = (rows: HandlerRows.t, run: run) => {
  if run->isGoingOn {
    run.hasMissed = true
    run.event.handler.eventsSinceMiss = 0
    // Its event runs again with everything at hand.
    if run.isAtTurn {
      run->neverStore
    }
  }
  rows->watchBurst(run)
}

// The answer to whoever awaits what a run asked for: a run that awaits a promise another
// one was given, such as one kept in a map outside the handler, asks for itself.
let answerTo = (rows: HandlerRows.t, wait: wait, takesError) => {
  let run = wait.askedBy
  switch RunScope.currentHandlerRun() {
  | Some(asker) if asker !== run => wait.askFor(asker)
  | _ =>
    switch wait.what {
    | OutputOf({outcome: None}) =>
      if !wait.holdsRun && !wait.isAnsweredAlone {
        wait.holdsRun = true
        run.missing = run.missing + 1
      }
      if !takesError {
        wait.isUnawaited = true
      }
    | _ => ()
    }
    wait.promise
  }
}

let toLazy = (rows: HandlerRows.t, wait: wait) =>
  LazyPromise.make(~ask=wait, ~answer=(wait, takesError) => rows->answerTo(wait, takesError))

let makeWait = (run: run, ~what, ~askFor, ~isAnsweredAlone) => {
  let {promise, resolve, reject} = Utils.Promise.withResolvers()
  {
    askedBy: run,
    askedInRound: run.round,
    what,
    askFor,
    promise,
    resolve,
    reject,
    holdsRun: false,
    isAnsweredAlone,
    isUnawaited: false,
  }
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
    rows->watchBurst(run)
  }
  let wait = run->makeWait(
    ~what,
    ~askFor,
    ~isAnsweredAlone=switch what {
    | OutputOf(_) => !run.holdsForEffects
    | RowOf(_) | RowsOf(_) => false
    },
  )
  if !wait.isAnsweredAlone {
    switch run.waits->Null.toOption {
    // What its branches further on asked for may be there already.
    | Some(waits)
      if (waits->Array.getUnsafe(waits->Array.length - 1)).askedInRound > wait.askedInRound =>
      waits->Array.splice(
        ~start=waits->Array.findIndex(({askedInRound}) => askedInRound > wait.askedInRound),
        ~remove=0,
        ~insert=[wait],
      )
    | _ => run.waits = run.waits->push(wait)
    }
  }
  wait
}

let isHeldUp = (run: run) => run.waits !== Null.null

// Whether what is at hand is the run's at once. One that is over or stops is told apart by
// no order any more.
let getsAnswersAtOnce = (run: run) => run.status !== Running || !(run->isHeldUp)

// Whether the run, which waited, has what it waited for.
let isReadyToGoOn = (run: run) => run->isHeldUp && run.missing === 0 && !run.isBurstWatched

// Whether the run is to go on where a walk comes to its event: what it reads from there on is
// what the events before leave by then, and it may still be stored.
let goesOnInWalk = (run: run) =>
  !run.isAtTurn && run.status === Running && !(run->isNeverStored) && run->isReadyToGoOn

let answerWith = (wait: wait, answer: result<unknown, exn>) =>
  switch answer {
  | Ok(value) => wait.resolve(value)
  | Error(exn) =>
    if wait.askedBy->isNeverStored {
      wait.promise->ignoreRejection
    }
    wait.reject(exn)
  }

let askAgain = ({askedBy: run} as wait: wait) =>
  wait.askFor(run)->settle(value => wait.resolve(value), exn => wait->answerWith(Error(exn)))

let giveAnswer = (rows: HandlerRows.t, {askedBy: run, what} as wait: wait) =>
  switch what {
  // A rollback may have come since it asked, or memory have let go of the row.
  | RowOf(_) | RowsOf(_) if !(run->isGoingOn) && run.status !== Done => wait->askAgain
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
    wait->answerWith(answer(row->Option.getUnsafe))
  | RowsOf({answer, written}) =>
    wait.resolve(
      rows
      ->HandlerRows.rowsOf(run, answer, ~written)
      ->(Utils.magic: array<Internal.entity> => unknown),
    )
  | OutputOf({outcome: Some(outcome)}) => wait->answerWith(outcome)
  | OutputOf({outcome: None, isCalled: true}) => wait.isAnsweredAlone = true
  | OutputOf({outcome: None, isCalled: false}) => wait->askAgain
  }

// Answers all the run asked for at once, now that it is there. What its branches ask for
// then belongs to the next round.
let answerRound = (rows: HandlerRows.t, run: run) => {
  run.asksWithoutWait = 0
  switch run.waits->Null.toOption {
  | None => ()
  | Some(waits) =>
    let {askedInRound} = waits->Array.getUnsafe(0)
    let later = waits->Array.filter(wait => wait.askedInRound > askedInRound)
    run.waits = later->Utils.Array.isEmpty ? Null.null : later->Null.make
    run.round = askedInRound + 1
    waits->Array.forEach(wait =>
      if wait.askedInRound === askedInRound {
        rows->giveAnswer(wait)
      }
    )
  }
}

// --- Runs left behind. ---

// Another run of the event takes over. This one gets no answer until the event is over, but for
// the outputs of effects it called and doesn't await: their calls end as they would.
let leaveBehind = (rows: HandlerRows.t, run: run) =>
  if !rows.answersRunsLeftBehind {
    let {waits} = run
    run.waits = Null.null
    run.callsToMake = Null.null
    waits->forEach(wait =>
      switch wait {
      | {isUnawaited: true, what: OutputOf({isCalled: true})} => rows->giveAnswer(wait)
      | _ => rows->HandlerRows.leaveUnanswered(wait)
      }
    )
  }

let leaveUntilItsTurn = (rows: HandlerRows.t, run: run) => {
  run.status = LeftUntilItsTurn
  rows->leaveBehind(run)
}

let answerUnanswered = (rows: HandlerRows.t, event: event) => {
  let {unanswered} = event
  event.unanswered = Null.null
  unanswered->forEach(wait => rows->giveAnswer(wait))
}

let makeWithheldCalls = (
  rows: HandlerRows.t,
  shouldMake: (outputCall, int) => bool,
) =>
  if rows.withheldCalls->Utils.Array.notEmpty {
    let {withheldCalls} = rows
    let toMake = []
    rows.withheldCalls =
      withheldCalls->Array.filterWithIndex((call, index) => {
        let isKept = !shouldMake(call, index)
        if !isKept {
          toMake->Array.push(call)->ignore
        }
        isKept
      })
    toMake->Array.forEach(({make}) => make())
  }

// Has the runs left behind of events that are over go on, and the oldest calls made of too
// many withheld.
let answerEventsOver = (rows: HandlerRows.t) => {
  let {unansweredEvents} = rows
  if unansweredEvents->Utils.Array.notEmpty && !(rows->HandlerRows.isRollingBack) {
    rows.unansweredEvents = []
    unansweredEvents->Array.forEach(event => rows->answerUnanswered(event))
  }
  let excess = rows.withheldCalls->Array.length - maxWithheldCalls
  if excess > 0 {
    rows->makeWithheldCalls((_, index) => index < excess)
  }
}

// The effect call the run waits for is over.
let outputArrived = (rows: HandlerRows.t, {askedBy: run, what} as wait: wait, outcome) => {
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
    rows->giveAnswer(wait)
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

// Storage refused what the run waits for, as far as `isRefused` tells.
let failReads = (run: run, exn, ~isRefused: waitedFor => bool) => {
  let {waits} = run
  run.waits = Null.null
  waits->forEach(wait =>
    if wait.what->isRefused {
      wait->answerWith(Error(exn))
    } else {
      run.waits = run.waits->push(wait)
    }
  )
}

// Storage refused all the run at its turn waits for.
let failAllReads = (run: run, exn) => {
  run.missing = run.missing - run.missingRows
  run.missingRows = 0
  run->failReads(exn, ~isRefused=what =>
    switch what {
    | OutputOf(_) => false
    | RowOf(_) | RowsOf(_) => true
    }
  )
}

// Has the run wait for rows. `want` has those brought that aren't at hand.
let waitForRows = (rows: HandlerRows.t, run: run, ~what, ~want: option<unit => unit>, ~askFor) => {
  let goesOnLeftBehind = rows->HandlerRows.goesOnLeftBehind(run)
  let isAsking = run->isGoingOn || goesOnLeftBehind
  if isAsking {
    rows->noteMiss(run)
    switch want {
    | Some(want) =>
      run.missing = run.missing + 1
      run.missingRows = run.missingRows + 1
      want()
    | None => ()
    }
  }
  rows->toLazy(
    if isAsking && (run.status === Running || goesOnLeftBehind) {
      rows->waitFor(run, ~what, ~askFor)
    } else {
      let wait = run->makeWait(~what, ~askFor, ~isAnsweredAlone=true)
      rows->HandlerRows.leaveUnanswered(wait)
      wait
    },
  )
}

// Whether the run gets what is at hand without a wait.
let mayAskOn = (run: run) => {
  run.asksWithoutWait = run.asksWithoutWait + 1
  run->getsAnswersAtOnce &&
    ((run.isAtTurn && run->isGoingOn) || run.asksWithoutWait <= maxAsksWithoutWait)
}

// It has all it waits for, but asks for too much before its turn.
let waitsForItsTurn = (run: run) =>
  run->isGoingOn && !run.isAtTurn && run.asksWithoutWait > maxAsksWithoutWait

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
    switch rows->HandlerRows.rowFor(run, cell) {
    | None if rows->HandlerRows.findForRun(run, cell) => rows->HandlerRows.rowFor(run, cell)
    | row => row
    }
  switch written === None ? find() : written {
  | exception exn => run->rejection(exn)
  | Some(row) if run->mayAskOn =>
    if written === None {
      rows->HandlerRows.see(run, cell)->ignore
    }
    run->toPromise(answer(row))
  | row =>
    rows->waitForRows(
      run,
      ~what=RowOf({cell, written, answer}),
      ~want=row === None ? Some(() => rows->HandlerRows.want(run, cell)) : None,
      ~askFor,
    )
  }
}

// The rows a filter matches.
let askRows = (rows: HandlerRows.t, run: run, answer: filterAnswer, ~askFor) => {
  let isKnown = answer.state === Known
  if isKnown && run->mayAskOn {
    rows
    ->HandlerRows.rowsOf(run, answer, ~written=run.writes)
    ->(Utils.magic: array<Internal.entity> => unknown)
    ->Promise.resolve
  } else {
    rows->waitForRows(
      run,
      ~what=RowsOf({answer, written: run.writes->copyWrites}),
      ~want=isKnown ? None : Some(() => rows->HandlerRows.wantAnswer(run, answer)),
      ~askFor,
    )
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
  if run.status !== Stored && run->writtenIn(cell) === None {
    rows->HandlerRows.write(run, cell, entity->Null.make)
  }
}

// Makes the calls the run held back. Each is of an input that only a run that sees other rows
// would change.
let makeCalls = (run: run) =>
  if run.callsToMake !== Null.null {
    let {callsToMake} = run
    run.callsToMake = Null.null
    run.event.calledBy = run->Null.make
    callsToMake->forEach(({make}) => make())
  }

// The output of an effect, which the run waits for as for a row. `call` makes the call. An
// event calls at once in one early run only, since each later one may call with another input:
// such a run holds its calls back until nothing it read may change any more. One left behind
// may ask with an input that no run that is stored does, so its call is made only if somebody
// turns out to need it.
let askOutput = (rows: HandlerRows.t, run: run, ~call: wait => unit, ~askFor) => {
  let output = OutputOf({outcome: None, isCalled: false})
  let callFor = (wait: wait) => {
    waitForIt: wait,
    make: () => {
      switch wait.what {
      | OutputOf(output) => output.isCalled = true
      | RowOf(_) | RowsOf(_) => ()
      }
      call(wait)
    },
  }
  let {event} = run
  let wait = if run->isGoingOn {
    rows->noteMiss(run)
    let wait = rows->waitFor(run, ~what=output, ~askFor)
    let mayCallNow =
      run.isAtTurn || event.calledBy === Null.null || event.calledBy === run->Null.make
    run.callsToMake = run.callsToMake->push(callFor(wait))
    if mayCallNow {
      run->makeCalls
    } else {
      rows.hasCallsToMake = true
    }
    wait
  } else {
    let wait = run->makeWait(~what=output, ~askFor, ~isAnsweredAlone=true)
    if rows->HandlerRows.goesOnLeftBehind(run) {
      rows.withheldCalls->Array.push(callFor(wait))->ignore
    } else {
      // Once the event is over, the run that was stored may have called for the same.
      rows->HandlerRows.leaveUnanswered(wait)
    }
    wait
  }
  rows->toLazy(wait)
}
