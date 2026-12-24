// One run of a handler. What the run would change (entity writes, deliveries) is
// held until the batch keeps it.
//
// A run is kept only if it went at the front, on what every event before its own
// left, and waited for nothing of `context`. So whatever takes its time never
// decides what is stored: parallel branches of a run that is kept go on in the
// order they asked, every time. Any other run only finds out what its event
// needs, and leaves it at hand for the run after it.
//
// A handler runs at least once per event, so a run allocates only what it uses.

// The run's latest change of every row of an entity it wrote, by key: a change,
// since a deleted row has no entity to hold.
type written = {
  entityConfig: Internal.entityConfig,
  changes: Utils.Map.t<string, Change.t<Internal.entity>>,
}

type ahead = {
  rows: RowsAhead.t,
  // Where a filter's rows are read into, with the tables: the batch's once it
  // runs, ones of no batch before.
  mutable filters: RowsLoader.t,
  mutable isBatchRunning: bool,
  // The runs of a slice that stop at their first go share one attempt, one after
  // the other: each is over before the next starts, and what goes on of them after
  // the slice is a run that was stopped.
  isShared: bool,
  // The go it is to stop at, and the one it got to (RunDepth).
  stopAt: int,
  mutable go: int,
  mutable isInGo: bool,
  mutable isStopped: bool,
  // What of `context` it waits for, and the event loop's turn it last had an
  // answer in.
  mutable openWaits: int,
  mutable turn: int,
}

type kind =
  // `countsAnyway`: its event ran so often, waiting every time, that this run is
  // kept whatever it waits for.
  | Front({loader: RowsLoader.t, countsAnyway: bool})
  | Ahead(ahead)

type rec t = {
  mutable event: HandlerEvent.t<t>,
  kind: kind,
  // No run of its event was over as it started, so context.isPreload is true in
  // it. One at the front that reads it is not kept.
  mutable isFirst: bool,
  mutable hasReadIsPreload: bool,
  // It waited for a row or an effect.
  mutable hasWaited: bool,
  mutable writes: Null.t<array<written>>,
  // What else it holds until kept, in order: deliveries, recorded effect
  // calls.
  mutable onKeep: Null.t<array<unit => unit>>,
  // What an earlier run of its event printed: this one starts with the same.
  mutable linesToSkip: int,
  // An effect or a read failed it, for the run after it to do again: its
  // `context` no longer works.
  mutable isAborted: bool,
  // It is over and not kept: nothing it left behind counts.
  mutable isSetAside: bool,
  mutable isKept: bool,
}

type event = HandlerEvent.t<t>

let make = (~event: event, ~kind): t => {
  let isFirst = !event.hasFinishedRun
  event.hasRun = true
  {
    event,
    kind,
    isFirst,
    hasReadIsPreload: false,
    hasWaited: false,
    writes: Null.null,
    onKeep: Null.null,
    linesToSkip: event.printedLines,
    isAborted: false,
    isSetAside: false,
    isKept: false,
  }
}

// Starts the next run that shares the attempt.
let startShared = (attempt: t, ahead, event: event) => {
  event.hasRun = true
  attempt.event = event
  attempt.isFirst = !event.hasFinishedRun
  attempt.writes = Null.null
  attempt.isAborted = false
  ahead.go = 0
  ahead.isStopped = false
  ahead.turn = ahead.rows.turn
}

// The run ahead asks for something, or is over. If it waited for nothing of
// `context` through a turn of the event loop, it waited for something of its own.
let noteOwnWaits = ({event}, ahead) =>
  if ahead.openWaits === 0 && ahead.turn !== ahead.rows.turn {
    ahead.turn = ahead.rows.turn
    switch event.depth {
    | Some(depth) => depth.neverStops = true
    | None => ()
    }
  }

// The run ahead asks for something. Whether it is to stop here: what it asks for
// is loaded, and it gets no answer.
let stopsNow = (attempt: t, ahead) =>
  if ahead.isStopped {
    true
  } else {
    attempt->noteOwnWaits(ahead)
    if !ahead.isInGo && ahead.go < ahead.stopAt {
      ahead.go = ahead.go + 1
      if ahead.go < ahead.stopAt {
        ahead.isInGo = true
        RowsLoader.onNextMicrotask(() => ahead.isInGo = false)
      }
    }
    ahead.go >= ahead.stopAt
  }

// Ends the run ahead once this go asked for all it wants.
let stop = (attempt: t, ahead) => {
  if !ahead.isStopped {
    ahead.isStopped = true
    if !ahead.isShared {
      RowsLoader.onNextMicrotask(() => attempt.isAborted = true)
    }
  }
  PreloadAbort.rejected
}

// What the run ahead asked for isn't at hand, and it waits.
let noteWaitAhead = ({event}, ahead) => {
  ahead.openWaits = ahead.openWaits + 1
  switch event.depth {
  | Some(depth) => depth->RunDepth.noteMiss(~go=ahead.go)
  | None => ()
  }
}

let noteAnswerAhead = ahead => {
  ahead.openWaits = ahead.openWaits - 1
  ahead.turn = ahead.rows.turn
}

let push = (array: Null.t<array<'a>>, value: 'a) =>
  switch array->Null.toOption {
  | Some(array) =>
    array->Array.push(value)->ignore
    array->Null.make
  | None => [value]->Null.make
  }

let forEach = (array: Null.t<array<'a>>, f) =>
  switch array->Null.toOption {
  | Some(array) => array->Array.forEach(f)
  | None => ()
  }

// A read of a run set aside, which never answers. A new promise for every
// read, so the run is garbage once nothing else holds it: one shared promise
// would keep every such run waiting on it alive.
let never = (): promise<'a> => Promise.make((_, _) => ())

// Whether the batch may still keep the run.
let mayCount = (attempt: t) =>
  switch attempt.kind {
  | Front(_) => !attempt.hasWaited && !attempt.hasReadIsPreload && !attempt.isSetAside
  | Ahead(_) => false
  }

// The run asked for something that isn't at hand.
let noteWait = (attempt: t) =>
  switch attempt.kind {
  | Front({countsAnyway: false}) => attempt.hasWaited = true
  | Front(_) | Ahead(_) => ()
  }

@send
external onSettled: (promise<'a>, unit => unit, unit => unit) => promise<unit> = "then"

// The indexer exits on an unhandled rejection. A run that isn't kept may fail
// with a call it made and doesn't await, which is no reason to.
let handled = (attempt: t, call: promise<'a>) => {
  if call !== PreloadAbort.rejected && !(attempt->mayCount) {
    call->onSettled(() => (), () => ())->ignore
  }
  call
}

// What the run makes of an answer, if it gets one.
let goOn = (call: promise<'a>, f: 'a => 'b): promise<'b> =>
  call === PreloadAbort.rejected ? PreloadAbort.rejected : call->Promise.thenResolve(f)

// What the run itself changed of the entity, which its own reads see.
let writtenOf = (attempt: t, ~entityConfig: Internal.entityConfig) =>
  switch attempt.writes->Null.toOption {
  | Some(writes) =>
    switch writes->Array.find(written => written.entityConfig === entityConfig) {
    | Some({changes}) => Some(changes)
    | None => None
    }
  | None => None
  }

let write = (attempt: t, ~entityConfig, ~entityKey, change) => {
  let changes = switch attempt->writtenOf(~entityConfig) {
  | Some(changes) => changes
  | None =>
    let changes = Utils.Map.make()
    attempt.writes = attempt.writes->push({entityConfig, changes})
    changes
  }
  changes->Utils.Map.set(entityKey, change)->ignore
}

// Runs `apply` when the batch keeps the run, now if it did.
let onKeep = (attempt: t, apply: unit => unit) =>
  if attempt.isKept {
    apply()
  } else if attempt->mayCount {
    attempt.onKeep = attempt.onKeep->push(apply)
  }

// Whether a line of the run is not to be printed. One at the front goes as the
// run after it will up to what it waits for, so its lines are printed as they
// come, and that one skips as many. Those of any other run are never printed, but
// for work left unawaited by one that is over: once, so not for a run whose event
// does the same again.
let dropsLine = ({event} as attempt: t) =>
  if attempt.isKept || (attempt.isSetAside && attempt.hasReadIsPreload && !attempt.hasWaited) {
    false
  } else if !(attempt->mayCount) {
    true
  } else if attempt.linesToSkip > 0 {
    attempt.linesToSkip = attempt.linesToSkip - 1
    true
  } else {
    event.printedLines = event.printedLines + 1
    false
  }

// What context.isPreload reads in the run.
let readIsPreload = (attempt: t) => {
  if attempt.isFirst {
    attempt.hasReadIsPreload = true
    switch attempt.event.depth {
    | Some(depth) => depth.neverStops = true
    | None => ()
    }
  }
  attempt.isFirst
}

// Keeps the run: what it changed is the batch's from now on.
let keep = (attempt: t, ~hostState, ~chainId) => {
  attempt.isKept = true
  attempt.writes->forEach(({entityConfig, changes}) => {
    let table =
      hostState->InMemoryStore.getInMemTable(
        ~entityConfig,
        ~scope=entityConfig->InMemoryStore.entityScope(~chainId),
      )
    changes->Utils.Map.forEach((change, _) => table->InMemoryTable.Entity.set(change))
  })
  attempt.onKeep->forEach(apply => apply())
  attempt.onKeep = Null.null
}

// The run is over and not kept.
let setAside = (attempt: t) => {
  attempt.isSetAside = true
  attempt.onKeep = Null.null
}
