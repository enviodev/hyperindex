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
  // Reads the rows of its filters into the tables of its event's batch.
  loader: RowsLoader.t,
  // The runs of a slice that stop at their first go share one attempt, one after
  // the other: each is over before the next starts, and what goes on of them after
  // the slice is a run that was stopped.
  isShared: bool,
  // The go it is to stop at, and the one it got to (RunDepth).
  stopAt: int,
  mutable go: int,
  // The tick that go is of.
  mutable tick: int,
  mutable isStopped: bool,
  // The last go in which something wasn't at hand.
  mutable deepestMiss: int,
}

type kind =
  // `countsAnyway`: its event ran so often, waiting every time, that this run is
  // kept whatever it waits for.
  | Front({loader: RowsLoader.t, rows: RowsAhead.t, countsAnyway: bool})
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
  event,
  kind,
  isFirst: !event.hasFinishedRun,
  hasReadIsPreload: false,
  hasWaited: false,
  writes: Null.null,
  onKeep: Null.null,
  linesToSkip: event.printedLines,
  isAborted: false,
  isSetAside: false,
  isKept: false,
}

// Starts the next run that shares the attempt.
let startShared = (attempt: t, ahead, event: event) => {
  attempt.event = event
  attempt.isFirst = !event.hasFinishedRun
  attempt.writes = Null.null
  attempt.isAborted = false
  ahead.go = 0
  ahead.tick = -1
  ahead.isStopped = false
}

// The run ahead asks for something. Whether it is to stop here: what it asks for
// is loaded, and it gets no answer.
let stopsNow = ahead =>
  if ahead.isStopped {
    true
  } else {
    let {rows} = ahead
    if ahead.tick !== rows.tick && ahead.go < ahead.stopAt {
      ahead.go = ahead.go + 1
      ahead.tick = rows.tick
      if !ahead.isShared {
        rows->RowsAhead.askTick
      }
    }
    ahead.go >= ahead.stopAt
  }

// Ends the run ahead once this go asked for all it wants.
let stop = (attempt: t, ahead) => {
  ahead.isStopped = true
  attempt.event.stoppedAt = ahead.stopAt
}

// Whether the run asked for the last it was to ask for.
let isStopped = (attempt: t) =>
  attempt.isAborted ||
  switch attempt.kind {
  | Ahead({isStopped}) => isStopped
  | Front(_) => false
  }

// Whether `context` no longer works in the run.
let isOver = (attempt: t) =>
  attempt.isAborted ||
  switch attempt.kind {
  // Those that share an attempt are over with the slice.
  | Ahead({isStopped: true, isShared: false, tick, rows}) => tick !== rows.tick
  | Ahead(_) | Front(_) => false
  }

// What the run ahead asked for in its `go`-th go wasn't at hand.
let noteMissAhead = ({event}, ahead, ~go) => {
  if go > ahead.deepestMiss {
    ahead.deepestMiss = go
  }
  switch event.depth {
  | Some(depth) => depth->RunDepth.noteMiss(~go)
  | None => ()
  }
}

// The front waits for what no run ahead asked for. If that of its event stopped
// before it could, others are to go further.
let noteUnforeseen = ({event}: t) =>
  switch event.depth {
  | Some(depth) if event.stoppedAt >= 0 && event.ranTo < RunDepth.toEnd =>
    depth->RunDepth.noteMiss(~go=event.stoppedAt + 1)
  | _ => ()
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

// Whether a run at the front is over and not kept: what it left unawaited has nothing
// left to hear. One ahead goes to its end, for whoever shares what it waits for.
let isUnheard = (attempt: t) =>
  switch attempt.kind {
  | Front(_) => attempt.isSetAside
  | Ahead(_) => false
  }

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
  if !(call->CutRead.is) && !(attempt->mayCount) {
    call->onSettled(() => (), () => ())->ignore
  }
  call
}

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
    | Some(depth) => depth.readsIsPreload = true
    | None => ()
    }
  }
  attempt.isFirst
}

// Keeps the run: what it changed is the batch's from now on.
let keep = (attempt: t, ~hostState, ~chainId, ~rows: RowsAhead.t) => {
  attempt.isKept = true
  attempt.writes->forEach(({entityConfig, changes}) => {
    let scope = entityConfig->InMemoryStore.entityScope(~chainId)
    let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
    let ahead = rows->RowsAhead.tableOf(~entityConfig, ~scope)
    changes->Utils.Map.forEach((change, entityKey) => {
      ahead->RowsAhead.forgetBrought(entityKey)
      table->InMemoryTable.Entity.set(change)
    })
    rows.loadersAhead->Array.forEach(loader =>
      switch loader->RowsLoader.findTable(~entityConfig, ~scope) {
      | Some(table) =>
        changes->Utils.Map.forEach((change, _) => table->InMemoryTable.Entity.takeOver(change))
      | None => ()
      }
    )
  })
  attempt.onKeep->forEach(apply => apply())
  attempt.onKeep = Null.null
}

// The run is over and not kept.
let setAside = (attempt: t) => {
  attempt.isSetAside = true
  attempt.onKeep = Null.null
}
