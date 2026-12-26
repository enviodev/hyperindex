// One run of a handler for an event, and the record it leaves: what it read, and
// what it would change, print, deliver and store. Every run is of this one kind.
//
// Events run early, on what the events before them are about to leave, and again as
// long as that turns out wrong. An event has its turn once all before it are stored:
// the record of an early run is stored then if everything it read is still so, and
// the event runs again otherwise. Nothing a run does shows before that.

// What a handler run handles: an item of a batch, or the rollback of a chain for
// `indexer.onRollback`.
type subject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t, handler: Internal.onRollbackHandler, rollback: Internal.rollback})

// Null when there is none.
type row = Null.t<Internal.entity>

type status =
  | Running
  // It asked for something that wasn't at hand and gets no answer: its event starts
  // again.
  | StoppedAtMiss
  | Done
  | Failed(exn)
  | Stored
  // Another run took its place, or its event isn't to be handled.
  | Dropped

type answerState =
  | NotAsked
  // Storage is yet to be asked, with others early runs want.
  | Wanted
  | BeingRead
  | Known
  // Memory let go of it, so nothing keeps it up to date.
  | LetGo

// A row of an entity, in one place for every run that reads or writes it.
type rec cell = {
  table: table,
  key: string,
  id: EntityId.t,
  // As the last stored event left it. None as long as only Rust or storage knows.
  mutable row: option<row>,
  // What the events the walk numbered `walk` passed so far leave, and the last of them that
  // wrote it.
  mutable walk: int,
  mutable left: row,
  mutable leftBy: Null.t<run>,
  // How many runs that aren't over may still change it, of those the walk passed.
  mutable mayChangeWalk: int,
  mutable mayChange: int,
  // Some run changed it since it is here.
  mutable isWritten: bool,
  // The runs that wait for the row.
  mutable waiting: Null.t<array<run>>,
  mutable isWanted: bool,
  // When it was last used: memory lets go of what wasn't for two eras.
  mutable era: int,
}

// The answer to a `getWhere`, kept up to date with every row stored.
and answer = {
  of_: table,
  filter: EntityFilter.t,
  matches: EntityFilter.matcher,
  rows: Map.t<string, cell>,
  // Counts the rows that came to match: with the rows it had, what a run saw of it.
  mutable joined: int,
  mutable state: answerState,
  mutable waitingRuns: Null.t<array<run>>,
  mutable usedIn: int,
}

// The answers a value of one field decides, by that value.
and answersByField = {
  fieldName: string,
  keyOf: unknown => unknown,
  byValue: Map.t<unknown, array<answer>>,
}

// Rows of an entity within one chain scope.
and table = {
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  // By row key. Those nothing used in a while are let go: the ones left in `cellsBefore`
  // when `cells` is.
  mutable cells: Map.t<string, cell>,
  mutable cellsBefore: Map.t<string, cell>,
  // What early runs asked for and Rust wasn't told of, for events from `first` to `last`.
  mutable wanted: array<cell>,
  mutable first: float,
  mutable last: float,
  // A read by id in this scope, naming none.
  conditions: array<LoadCondition.t>,
  // By filter.
  mutable answers: Map.t<string, answer>,
  mutable answersByField: array<answersByField>,
  // Those of ranges and of several fields, which no single value decides.
  mutable otherAnswers: array<answer>,
  // For each read of filters under way, the keys of the rows stored since it started and
  // of those Rust didn't have by then: what it brings of them is out of date.
  mutable changedSinceRead: array<Utils.Set.t<string>>,
  // The share of rows not at hand here that Rust had lately.
  mutable foundShare: float,
  mutable lookups: int,
}

and read = {cell: cell, seen: row}
and write = {writtenCell: cell, mutable to_: row}

// What a run wrote, each row once.
and writes = {
  list: array<write>,
  // By cell, once there are too many to look through.
  mutable byCell: Null.t<Map.t<cell, write>>,
}
and answerRead = {answer: answer, joinedThen: int}

// Something a run asked for that it goes on without once it is there.
and wait = {
  run: run,
  // Those of a lower round are answered first: the run's branches go on in the order they
  // would have with everything at hand.
  round: int,
  what: waitedFor,
  // Asks the same for a run that awaits what this one asked for.
  askFor: run => promise<unknown>,
  promise: promise<unknown>,
  resolve: unknown => unit,
  reject: exn => unit,
  // The run goes on only once this is there. An effect does so once the run awaits it: it
  // may never end.
  mutable holdsRun: bool,
  // The run went on without it, so it is answered as it comes.
  mutable isAnsweredAlone: bool,
  // Who waits for it takes no error: one would be a rejection nobody handles.
  mutable takesNoError: bool,
}

and waitedFor =
  // `written` is what the run itself had written there when it asked.
  | RowOf({cell: cell, written: option<row>, answer: row => result<unknown, exn>})
  | RowsOf({answer: answer, written: Null.t<writes>})
  | OutputOf({mutable outcome: option<result<unknown, exn>>})

and run = {
  event: event,
  hostState: HostState.t,
  isAtTurn: bool,
  // An early run that isn't to stop at what it misses, but to go on to its end once that
  // is there, for its event to have it all at hand after.
  waitsForAnswers: bool,
  mutable status: status,
  // It asked for something that wasn't at hand.
  mutable hasMissed: bool,
  // What it leaves may be stored. Never of a run that waited, but at its event's turn where
  // `countsAnyway`: how its parallel calls went on may be up to timing otherwise.
  mutable mayCount: bool,
  mutable countsAnyway: bool,
  // What `context.isPreload` is in it, once read.
  mutable isPreload: option<bool>,
  // It is to stop once it asked for all it can without an answer.
  mutable isStopping: bool,
  // It stopped at something that starting again before its event's turn is no help with.
  mutable startsAgainAtTurn: bool,
  // It stopped at an effect it mustn't call yet.
  mutable isCallWithheld: bool,
  // All it waited for is there.
  mutable isReady: bool,
  // It was, but what it read may yet change in too many ways to start again.
  mutable isHeldBack: bool,
  // It took the place of one that something it read had changed for. Until its go is over.
  mutable isRerun: bool,
  // It asked for something nobody had.
  mutable hasAskedAnew: bool,
  // What it waits for that isn't there yet, and how much of it is rows.
  mutable missing: int,
  mutable missingRows: int,
  mutable waits: Null.t<array<wait>>,
  // Of what it asks for now, and whether more of that round may come.
  mutable round: int,
  mutable isRoundOpen: bool,
  mutable holdsForEffects: bool,
  // Its go, which is all it asks for until it waits for an answer, is looked at once over.
  mutable isGoWatched: bool,
  mutable reads: Null.t<array<read>>,
  mutable answerReads: Null.t<array<answerRead>>,
  mutable writes: Null.t<writes>,
  // The rows a `getOrCreate` it waited for created.
  mutable created: Null.t<Map.t<cell, row>>,
  // `context.chain` as it saw it.
  mutable chains: option<Internal.chains>,
  mutable usedOutputs: Null.t<array<EffectState.usedOutput>>,
  // Its log lines, and what else is to happen once it is stored, in order.
  mutable lines: Null.t<array<unit => unit>>,
  mutable onStored: Null.t<array<unit => unit>>,
  // Its lines print as they come: its event has been stuck at its turn.
  mutable printsLines: bool,
  mutable linesToSkip: int,
  startedAt: Clock.timeRef,
  mutable stuckTimer: Null.t<Clock.timer>,
}

and event = {
  subject: subject,
  chainId: ChainId.t,
  // What its handler's changes belong to: its item's block, or for onRollback the
  // rollback's diff, which the same write commits.
  block: ChangeBlock.t,
  handler: handler,
  // Its place among all the events JavaScript was handed. Events nearer the front have
  // lower ones, but for those of chains whose batches overtook.
  position: float,
  // The latest.
  mutable run: Null.t<run>,
  mutable runs: int,
  // Early runs since something it read changed.
  mutable earlyRuns: int,
  mutable runsAtTurn: int,
  // The early run that called effects. Another one is not to, unless nothing it read may
  // change any more.
  mutable calledBy: Null.t<run>,
  // What effect calls at its turn failed with, by effect and input: a run told so waits
  // for nothing.
  mutable failedCalls: Null.t<Map.t<string, exn>>,
  // It has waited at its turn for long: its lines print as they come.
  mutable isStuck: bool,
  // How many of its log lines are printed: its next run starts with the same.
  mutable printedLines: int,
}

// What the runs of one handler showed so far.
and handler = {
  stat: option<HostState.handlerStat>,
  mutable eventsSinceMiss: int,
  // Of the early runs whose event had its turn, the share that was stored lately.
  mutable storedShare: float,
  // For how many seconds more early runs may start again because something they read
  // changed, without finding anything out.
  mutable rerunSeconds: float,
}

// Most lists of a run stay empty, and there are many runs.
let push = (list: Null.t<array<'a>>, value: 'a) =>
  switch list->Null.toOption {
  | Some(array) =>
    array->Array.push(value)->ignore
    list
  | None => [value]->Null.make
  }

let forEach = (list: Null.t<array<'a>>, f) =>
  switch list->Null.toOption {
  | Some(array) => array->Array.forEach(f)
  | None => ()
  }

let isEmpty = (list: Null.t<array<'a>>) => list === Null.null

let handlerLogger = ({event, hostState}: run) =>
  switch event.subject {
  | Item(item) => hostState->HostState.loggerForItem(item)
  | Rollback({chainId}) =>
    (hostState->HostState.getChain(~chainId)).logger->Logger.withFields({"handler": "onRollback"})
  }

// What so many events in a row that miss nothing show: their handler finds all it asks for
// at hand.
let eventsToTrustHandler = 64
let mayMiss = (handler: handler) => handler.eventsSinceMiss < eventsToTrustHandler

let writesToLookThrough = 16

let findWrite = ({list, byCell}: writes, cell) =>
  switch byCell->Null.toOption {
  | Some(byCell) => byCell->Map.get(cell)
  | None => list->Array.find(({writtenCell}) => writtenCell === cell)
  }

let addWrite = (writes: writes, cell, row) =>
  switch writes->findWrite(cell) {
  | Some(write) => write.to_ = row
  | None =>
    let write = {writtenCell: cell, to_: row}
    writes.list->Array.push(write)->ignore
    switch writes.byCell->Null.toOption {
    | Some(byCell) => byCell->Map.set(cell, write)
    | None if writes.list->Array.length > writesToLookThrough =>
      writes.byCell =
        writes.list->Array.map(write => (write.writtenCell, write))->Map.fromArray->Null.make
    | None => ()
    }
  }

let copyWrites = (writes: Null.t<writes>) =>
  switch writes->Null.toOption {
  | Some({list}) =>
    let copy = {list: [], byCell: Null.null}
    list->Array.forEach(({writtenCell, to_}) => copy->addWrite(writtenCell, to_))
    copy->Null.make
  | None => Null.null
  }

let writtenIn = ({writes}: run, cell) =>
  switch writes->Null.toOption {
  | Some(writes) =>
    switch writes->findWrite(cell) {
    | Some({to_}) => Some(to_)
    | None => None
    }
  | None => None
  }

// What `context.isPreload` reads in the run. It is false only in a run that counts, which
// it does from there on, whatever it waits for: what follows happens once per event.
let readIsPreload = (run: run) =>
  switch run.isPreload {
  | Some(isPreload) => isPreload
  | None =>
    let {event} = run
    let isPreload =
      !run.countsAnyway &&
      (!run.isAtTurn || !run.mayCount || (event.runs === 1 && event.handler->mayMiss))
    run.isPreload = Some(isPreload)
    if isPreload {
      run.mayCount = false
    } else {
      run.countsAnyway = true
    }
    isPreload
  }

// Prints the line, or holds it until its run is stored. The lines of a run that isn't are
// of the run after it to print.
let print = (run: run, line: unit => unit) =>
  switch run.status {
  | Stored => line()
  // Only the run in which `isPreload` is true does what it left going.
  | Dropped if run.isPreload === Some(true) && !run.hasMissed => line()
  | Dropped | StoppedAtMiss => ()
  | Running | Done | Failed(_) =>
    if run.isAtTurn || run.mayCount {
      if run.linesToSkip > 0 {
        run.linesToSkip = run.linesToSkip - 1
      } else if run.printsLines {
        run.event.printedLines = run.event.printedLines + 1
        line()
      } else {
        run.lines = run.lines->push(line)
      }
    }
  }

let printHeldLines = (run: run) => {
  run.printsLines = true
  run.lines->forEach(line => {
    run.event.printedLines = run.event.printedLines + 1
    line()
  })
  run.lines = Null.null
}

// Runs `apply` once the run is stored, now if it is.
let onStored = (run: run, apply: unit => unit) =>
  switch run.status {
  | Stored => apply()
  | Dropped | StoppedAtMiss => ()
  | Running | Done | Failed(_) => run.onStored = run.onStored->push(apply)
  }

// Whether a rejection of a promise nobody handles, which the run made, is none of the
// indexer's: a run that isn't stored is followed by one that is, and meets it again.
let takesRejection = (run: run) =>
  if run.status === Stored || (run.isAtTurn && run.mayCount) {
    false
  } else {
    run.mayCount = false
    true
  }
