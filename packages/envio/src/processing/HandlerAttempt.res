// One run of a handler against the rows its batch holds. What the run would
// change (entity writes, deliveries, log lines) is held until the batch keeps
// it, in event order.
//
// Most runs go in that order, so nothing they read can go stale. One started
// ahead of it, for its waiting to overlap other runs', is kept only if no run
// kept since it started wrote what it read, and is run again otherwise.
//
// A handler can run more than once per event, so a run allocates only what it
// uses.

// A row a run asked for and the batch doesn't hold.
type miss =
  | ById({table: InMemoryTable.Entity.t, entityId: EntityId.t})
  | ByFilter({table: InMemoryTable.Entity.t, filter: EntityFilter.t})

// The run's latest change of every row of a table it wrote, by key: a change,
// since a deleted row has no entity to hold.
type written = {
  table: InMemoryTable.Entity.t,
  changes: Utils.Map.t<string, Change.t<Internal.entity>>,
}

type rec t = {
  // Its place among the runs the batch keeps.
  position: int,
  // The batch's item it is for, None for an onRollback.
  item: option<int>,
  isInOrder: bool,
  // Its event may run once more after it, for what it waits for to be at hand
  // by then.
  mayRepeat: bool,
  // The effect calls it waited for, and those the run in order before it did.
  // One still not at hand after that failed or never ends: running again brings
  // nothing. One started ahead calls an effect once, where a run in order tries
  // until there is an output, so what it waited for says nothing.
  mutable missedCalls: Null.t<Utils.Set.t<string>>,
  callsMissedBefore: Null.t<Utils.Set.t<string>>,
  // How many runs the batch had kept when this one started.
  startedAt: int,
  // context.isPreload: true in the first run of an event.
  isPreload: bool,
  // It read context.isPreload as true and may have skipped work for it, so
  // the batch runs the event again rather than keep it.
  mutable readIsPreload: bool,
  // Every row it read by id, held or not: its table and key, side by side.
  // Of a run started ahead only.
  mutable readTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable readKeys: Null.t<array<string>>,
  // Every table it filtered with getWhere.
  mutable filteredTables: Null.t<array<InMemoryTable.Entity.t>>,
  mutable writes: Null.t<array<written>>,
  // What else it holds until kept, in order: deliveries, recorded effect
  // calls.
  mutable onKeep: Null.t<array<unit => unit>>,
  // The log lines it holds, in order.
  mutable heldLines: Null.t<array<unit => unit>>,
  // The run in order waits for something, so its lines are printed at once.
  mutable printsLines: bool,
  // How many, those an earlier run of its event printed included.
  mutable printedLines: int,
  // What an earlier run of its event printed before it turned out to run
  // again: this one starts with the same.
  mutable linesToSkip: int,
  rows: rows,
  // Started ahead, an effect it called or a read it waited for failed: its
  // `context` no longer works.
  mutable isAborted: bool,
  // Started ahead, it went on using its `context` after it resolved: the run
  // in order is to say so.
  mutable hasLeaked: bool,
  // Things a run asks for in one go, before any answer, are asked for by
  // parallel branches, or read together.
  mutable isAsking: bool,
  // Of the latest go: how much was asked for, how much of it wasn't at hand,
  // and how much of that came since.
  mutable asked: int,
  mutable waiting: int,
  mutable ended: int,
  // Waits of earlier goes not over yet.
  mutable openWaits: int,
  // The first of the latest go's waits just ended; whether the others end
  // with it is known by the next microtask. Lines are held until then.
  mutable isGathering: bool,
  // How long storage or an effect took may have decided which of its branches
  // went on first, and with it what the run stores: it is run again, on what is
  // at hand by then. Where nothing waits, branches go on in the order they
  // asked.
  mutable isOrderedByWaits: bool,
  // How many of the held lines came before that: the next run starts with the
  // same.
  mutable linesInOrder: int,
  // Set aside for a run again: nothing it does from then on counts.
  mutable isAbandoned: bool,
  mutable isKept: bool,
  // Its calls not settled yet, of a run started ahead. One nobody awaits may
  // still write or fail, which the run in order is to do in its turn.
  mutable openCalls: int,
  // The last read it waited for.
  mutable lastRead: Null.t<promise<unit>>,
}
// How a run gets the rows its batch doesn't hold yet.
and rows = {
  // Null once the batch holds what the run missed; what to wait for until
  // then otherwise.
  bring: (t, miss) => Null.t<promise<unit>>,
  // The read bringing every row a filter matches, while it is in flight: the
  // filter's index is not complete before.
  filterPending: (t, ~table: InMemoryTable.Entity.t, ~filterKey: string) => option<promise<unit>>,
  // The run calls something that takes its time: an effect with no output in
  // memory.
  noteWait: t => unit,
}

let make = (
  ~position,
  ~item,
  ~isInOrder,
  ~mayRepeat,
  ~callsMissedBefore,
  ~startedAt,
  ~isPreload,
  ~linesToSkip,
  ~rows,
): t => {
  position,
  item,
  isInOrder,
  mayRepeat,
  missedCalls: Null.null,
  callsMissedBefore,
  startedAt,
  isPreload,
  readIsPreload: false,
  rows,
  readTables: Null.null,
  readKeys: Null.null,
  filteredTables: Null.null,
  writes: Null.null,
  onKeep: Null.null,
  heldLines: Null.null,
  printsLines: isInOrder && !isPreload,
  printedLines: 0,
  linesToSkip,
  isAborted: false,
  hasLeaked: false,
  isAsking: false,
  asked: 0,
  waiting: 0,
  ended: 0,
  openWaits: 0,
  isGathering: false,
  isOrderedByWaits: false,
  linesInOrder: 0,
  isAbandoned: false,
  isKept: false,
  openCalls: 0,
  lastRead: Null.null,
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

@send
external onSettled: (promise<'a>, unit => unit, unit => unit) => promise<unit> = "then"

// Runs `f` once the microtasks queued by now have. Node's queueMicrotask does
// the same but makes an async resource per call, which every read would pay.
let resolved = Promise.resolve()
let onNextMicrotask = (f: unit => unit) => resolved->Promise.thenResolve(f)->ignore

let setOrderedByWaits = (attempt: t) =>
  if !attempt.isOrderedByWaits {
    attempt.isOrderedByWaits = true
    attempt.linesInOrder = switch attempt.heldLines->Null.toOption {
    | Some(lines) => lines->Array.length
    | None => 0
    }
  }

// The run writes or asks for something.
let noteStep = (attempt: t) =>
  if attempt.openWaits > 0 {
    attempt->setOrderedByWaits
  }

// The run asks for something, at hand or not.
let noteAsk = (attempt: t) =>
  if attempt.mayRepeat && !attempt.isOrderedByWaits {
    attempt->noteStep
    if attempt.isAsking {
      attempt.asked = attempt.asked + 1
    } else {
      attempt.isAsking = true
      attempt.asked = 1
      attempt.waiting = 0
      attempt.ended = 0
      onNextMicrotask(() => {
        attempt.isAsking = false
        if attempt.waiting > 0 {
          attempt.openWaits = attempt.openWaits + attempt.waiting

          // What is at hand goes on before what isn't.
          if attempt.waiting !== attempt.asked {
            attempt->setOrderedByWaits
          }
        }
      })
    }
  }

let printHeld = (attempt: t) => {
  attempt.heldLines->forEach(print => {
    attempt.printedLines = attempt.printedLines + 1
    print()
  })
  attempt.heldLines = Null.null
}

// What the run just asked for isn't at hand. Returns what to call once the wait
// is over, before the run goes on.
let miss = (attempt: t): option<unit => unit> =>
  if !attempt.mayRepeat || attempt.isOrderedByWaits {
    None
  } else if !attempt.isAsking {
    attempt->setOrderedByWaits
    None
  } else {
    let place = attempt.waiting
    attempt.waiting = place + 1
    let onOver = () => {
      attempt.openWaits = attempt.openWaits - 1
      if place !== attempt.ended || (place > 0 && !attempt.isGathering) {
        attempt->setOrderedByWaits
      }
      attempt.ended = attempt.ended + 1
      if place === 0 && attempt.waiting > 1 {
        // Those that end together do so one right after another.
        attempt.isGathering = true
        onNextMicrotask(() => {
          attempt.isGathering = false
          if attempt.ended !== attempt.waiting {
            attempt->setOrderedByWaits
          } else if attempt.printsLines && !attempt.isOrderedByWaits {
            attempt->printHeld
          }
        })
      }
    }
    Some(onOver)
  }

// The same for a read, before the run gets hold of `wait`.
let noteMissedRead = (attempt: t, wait: promise<unit>) =>
  switch attempt->miss {
  | Some(onOver) => wait->onSettled(onOver, onOver)->ignore
  | None => ()
  }

// Listens to a call without handling its failure: one nobody awaits is still to
// fail the indexer.
let passOn: (promise<'a>, unit => unit) => promise<'a> = %raw(`(call, onOver) =>
  call.then((output) => { onOver(); return output; }, (error) => { onOver(); throw error; })`)

// The same for an effect call, told by its key. Returns the call to hand to the
// run.
let noteMissedCall = (attempt: t, call: promise<'a>, ~key): promise<'a> =>
  if !attempt.mayRepeat {
    call
  } else {
    let missedCalls = switch attempt.missedCalls->Null.toOption {
    | Some(missedCalls) => missedCalls
    | None =>
      let missedCalls = Utils.Set.make()
      attempt.missedCalls = missedCalls->Null.make
      missedCalls
    }
    missedCalls->Utils.Set.add(key)->ignore
    let isMissedAgain = switch attempt.callsMissedBefore->Null.toOption {
    | Some(calls) => calls->Utils.Set.has(key)
    | None => false
    }
    switch isMissedAgain ? None : attempt->miss {
    | Some(onOver) => call->passOn(onOver)
    | None => call
    }
  }

let read = (attempt: t, ~table, ~entityKey) =>
  if !attempt.isInOrder {
    attempt.readTables = attempt.readTables->push(table)
    attempt.readKeys = attempt.readKeys->push(entityKey)
  }

let filtered = (attempt: t, ~table) =>
  if !attempt.isInOrder {
    attempt.filteredTables = attempt.filteredTables->push(table)
  }

// What the run itself changed in the table, which its own reads see.
let writtenIn = (attempt: t, ~table) =>
  switch attempt.writes->Null.toOption {
  | Some(writes) =>
    switch writes->Array.find(written => written.table === table) {
    | Some({changes}) => Some(changes)
    | None => None
    }
  | None => None
  }

let write = (attempt: t, ~table, ~entityKey, change) => {
  let changes = switch attempt->writtenIn(~table) {
  | Some(changes) => changes
  | None =>
    let changes = Utils.Map.make()
    attempt.writes = attempt.writes->push({table, changes})
    changes
  }
  changes->Utils.Map.set(entityKey, change)->ignore
}

// Runs `apply` now if the run is kept, when the batch keeps it otherwise, and
// never for a run set aside.
let onKeep = (attempt: t, apply: unit => unit) =>
  if attempt.isKept {
    apply()
  } else if !attempt.isAbandoned {
    attempt.onKeep = attempt.onKeep->push(apply)
  }

// Prints the lines the run held, and those to come at once: the run counts, or
// has long enough to go for its lines to be of use now.
let printLines = (attempt: t) => {
  attempt.printsLines = true
  attempt->printHeld
}

// The run in order waits for something. Up to the wait that has it run again,
// it goes as the next run will, so the lines printed are that one's too.
let printLinesSoFar = (attempt: t) =>
  if attempt.readIsPreload {
    ()
  } else if attempt.isOrderedByWaits {
    switch attempt.heldLines->Null.toOption {
    | Some(lines) =>
      let inOrder = lines->Array.slice(~start=0, ~end=attempt.linesInOrder)
      attempt.heldLines = lines->Array.slice(~start=attempt.linesInOrder)->Null.make
      attempt.linesInOrder = 0
      inOrder->Array.forEach(print => {
        attempt.printedLines = attempt.printedLines + 1
        print()
      })
    | None => ()
    }
  } else {
    attempt->printLines
  }

// Takes a line of a run that may be set aside, to print it when the run is
// not. False for one to print at once, such as those of work a run that is over
// left unawaited.
let holdLine = (attempt: t, print: unit => unit) =>
  if attempt.isAbandoned || attempt.isKept {
    false
  } else if attempt.linesToSkip > 0 {
    attempt.linesToSkip = attempt.linesToSkip - 1
    attempt.printedLines = attempt.printedLines + 1
    true
  } else if attempt.printsLines && !attempt.isOrderedByWaits && !attempt.isGathering {
    attempt.printedLines = attempt.printedLines + 1
    false
  } else {
    attempt.heldLines = attempt.heldLines->push(print)
    true
  }

// What context.isPreload reads in the run. False in a first run whose lines
// are printed: running it again would print them twice, so it is to be kept.
let readIsPreload = (attempt: t) => {
  if attempt.isPreload && !attempt.printsLines {
    attempt.readIsPreload = true
  }
  attempt.readIsPreload
}

// The batch can keep the run: it ran as a run in order would have, and no run
// kept since it started wrote what it read.
let isValid = (attempt: t) => {
  let startedAt = attempt.startedAt
  let isValid = ref(
    !attempt.readIsPreload &&
    !attempt.isOrderedByWaits &&
    !attempt.isAborted &&
    !attempt.hasLeaked &&
    attempt.openCalls === 0,
  )
  switch (attempt.readTables->Null.toOption, attempt.readKeys->Null.toOption) {
  | (Some(tables), Some(keys)) =>
    let index = ref(0)
    while isValid.contents && index.contents < tables->Array.length {
      let table: InMemoryTable.Entity.t = tables->Array.getUnsafe(index.contents)
      switch table.keptAt->Utils.Map.get(keys->Array.getUnsafe(index.contents)) {
      | Some(at) if at >= startedAt => isValid := false
      | _ => ()
      }
      index := index.contents + 1
    }
  | _ => ()
  }
  attempt.filteredTables->forEach((table: InMemoryTable.Entity.t) =>
    if table.tableKeptAt >= startedAt {
      isValid := false
    }
  )
  isValid.contents
}

// Keeps the run, the batch having kept `kept` before it. `isTracked`: some run
// started ahead may have read what this one writes.
let keep = (attempt: t, ~kept, ~isTracked) => {
  attempt.isKept = true
  attempt.writes->forEach(({table, changes}) => {
    changes->Utils.Map.forEach((change, entityKey) => {
      table->InMemoryTable.Entity.set(change)
      if isTracked {
        table.keptAt->Utils.Map.set(entityKey, kept)->ignore
      }
    })
    table.tableKeptAt = kept
  })
  attempt->printLines
  attempt.onKeep->forEach(apply => apply())
  attempt.onKeep = Null.null
}
