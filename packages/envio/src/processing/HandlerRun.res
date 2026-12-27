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

// What an event waits for whose run asked for something it can't have yet. It starts again
// then, on what the ones before it leave by then.
type stoppedUntil =
  | UntilAnswersCome
  // They came.
  | UntilNextWalk
  // It is to call an effect only once nothing it read may change any more.
  | UntilItMayCallEffects
  // Starting again sooner is no help.
  | UntilItsTurn

type status =
  | Running
  // Its event is to start again, once this run asked for all it can without an answer.
  | Stopping(stoppedUntil)
  // Left behind, as one that is over or dropped: see `RunWaits`.
  | Stopped(stoppedUntil)
  | Done
  | Failed(exn)
  | Stored
  // Another run took its place, or its event isn't to be handled.
  | Dropped

// Whether what the run leaves is stored, once it is over at its event's turn.
type storing =
  // If what it read is still so.
  | IfItWaitsForNothing
  | WhateverItWaitsFor
  | Never

type filterAnswerState =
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
  // As Rust and storage take it, once some run asked for the row.
  mutable idText: option<string>,
  // As the last stored event left it. None as long as only Rust or storage knows.
  mutable row: option<row>,
  // What the events passed so far by the walk of number `leftInWalk` leave, and the last of
  // them that wrote it.
  mutable leftInWalk: int,
  mutable leftRow: row,
  mutable leftBy: Null.t<run>,
  // How many runs that aren't over may still change it, of those the walk of number
  // `mayChangeInWalk` passed.
  mutable mayChangeInWalk: int,
  mutable runsThatMayChange: int,
  // Some run changed it since it is here.
  mutable isWritten: bool,
  // The runs that wait for the row.
  mutable waiting: Null.t<array<run>>,
  mutable isWanted: bool,
  // When it was last used: memory lets go of what wasn't for two eras.
  mutable era: int,
}

// The answer to a `getWhere`, kept up to date with every row stored.
and filterAnswer = {
  answerTable: table,
  filter: EntityFilter.t,
  matches: EntityFilter.matcher,
  rows: Map.t<string, cell>,
  // Counts the rows that came to match: with the rows it had, what a run saw of it.
  mutable joined: int,
  mutable state: filterAnswerState,
  mutable waitingRuns: Null.t<array<run>>,
  mutable usedIn: int,
}

// The answers a value of one field decides, by that value.
and answersByField = {
  fieldName: string,
  keyOf: unknown => unknown,
  byValue: Map.t<unknown, array<filterAnswer>>,
}

// Answers a changed row is compared with.
and answersToUpdate = {
  byField: array<answersByField>,
  // Those of ranges and of several fields, which no single value decides.
  others: array<filterAnswer>,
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
  mutable answers: Map.t<string, filterAnswer>,
  mutable answersToUpdate: answersToUpdate,
  // For each read of filters under way, the keys of the rows stored since it started and
  // of those Rust didn't have by then: what it brings of them is out of date.
  mutable changedSinceRead: array<Utils.Set.t<string>>,
  // The share of rows not at hand here that Rust had lately, and how often one wasn't.
  mutable foundShare: float,
  mutable readsNotAtHand: int,
}

and read = {cell: cell, seen: row}
and write = {writtenCell: cell, mutable writtenRow: row}

// What a run wrote, each row once.
and writes = {
  list: array<write>,
  // By cell, once there are too many to look through.
  mutable byCell: Null.t<Map.t<cell, write>>,
}
and answerRead = {answer: filterAnswer, joinedThen: int}

// Something a run asked for that it goes on without once it is there.
and wait = {
  askedBy: run,
  // Those of a lower round are answered first: the run's branches go on in the order they
  // would have with everything at hand.
  askedInRound: int,
  what: waitedFor,
  // Asks the same again, for this run or for another that awaits what it asked for.
  askFor: run => promise<unknown>,
  promise: promise<unknown>,
  resolve: unknown => unit,
  reject: exn => unit,
  // The run goes on only once this is there. An effect does so once the run awaits it: it
  // may never end.
  mutable holdsRun: bool,
  // The run went on without it, so it is answered as it comes.
  mutable isAnsweredAlone: bool,
  // Used without an await, as in `promise.then(use)`.
  mutable isUnawaited: bool,
}

and waitedFor =
  // `written` is what the run itself had written there when it asked.
  | RowOf({cell: cell, written: option<row>, answer: row => result<unknown, exn>})
  | RowsOf({answer: filterAnswer, written: Null.t<writes>})
  | OutputOf({mutable outcome: option<result<unknown, exn>>})
  // Of an effect that isn't called without need.
  | OutputNotCalledFor

and run = {
  event: event,
  hostState: HostState.t,
  isAtTurn: bool,
  // It is left behind at what isn't at hand. Another goes on once that is there, for its event
  // to have it all at hand after.
  stopsAtMisses: bool,
  mutable status: status,
  // It asked for something that wasn't at hand.
  mutable hasMissed: bool,
  mutable storing: storing,
  // An effect it called failed: whatever it asks `context` for is an error from then on.
  mutable isAborted: bool,
  // How often it asked for rows since it last waited.
  mutable asksWithoutWait: int,
  // What `context.isPreload` is in it, once read.
  mutable isPreload: option<bool>,
  // It took the place of one that something it read had changed for. Until its burst is over.
  mutable isRerun: bool,
  // It asked for something nobody had.
  mutable hasAskedAnew: bool,
  // It called an effect nobody called for that input.
  mutable hasCalledAnew: bool,
  // It is to tell whether first runs so far ahead find anything out. Until its burst is over.
  mutable isProbe: bool,
  // What it waits for that isn't there yet, and how much of it is rows.
  mutable missing: int,
  mutable missingRows: int,
  mutable waits: Null.t<array<wait>>,
  // Of what it asks for now, and whether more of that round may come.
  mutable round: int,
  mutable isRoundOpen: bool,
  mutable holdsForEffects: bool,
  // Its burst, which is all it does until no microtask of it is left, is looked at once
  // over.
  mutable isBurstWatched: bool,
  mutable reads: Null.t<array<read>>,
  mutable answerReads: Null.t<array<answerRead>>,
  mutable writes: Null.t<writes>,
  // The rows a `getOrCreate` it waited for created.
  mutable created: Null.t<Map.t<cell, row>>,
  mutable usedOutputs: Null.t<array<EffectState.usedOutput>>,
  // Its log lines, and what else is to happen once it is stored, in order.
  mutable lines: Null.t<array<unit => unit>>,
  mutable onStored: Null.t<array<unit => unit>>,
  mutable linesMade: int,
  startedAt: Clock.timeRef,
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
  // An early run of it waited for something. What the handler holds then stays in memory
  // until the event is over.
  mutable hasPausedRun: bool,
  // The early run that called effects. Another one is not to, unless nothing it read may
  // change any more.
  mutable calledBy: Null.t<run>,
  // What effect calls at its turn failed with, by effect and input: a run told so waits
  // for nothing.
  mutable failedCalls: Null.t<Map.t<string, exn>>,
  // What its runs left behind wait for. They get it once the event is over, or sooner where
  // somebody waits for them.
  mutable unanswered: Null.t<array<wait>>,
  // It has waited at its turn for long: its lines print as they come.
  mutable isStuck: bool,
  // How many of its log lines are printed: its next run makes the same first.
  mutable linesPrinted: int,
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
  // Far ahead only one event in so many starts, where most that did asked for nothing but what
  // was on its way already. The others start nearer to their turn, and find it at hand.
  mutable eventsPerProbe: int,
  // Of the runs far ahead that missed something, the share that asked for what nobody had.
  mutable newAskShare: float,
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
  | Some(write) => write.writtenRow = row
  | None =>
    let write = {writtenCell: cell, writtenRow: row}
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
    list->Array.forEach(({writtenCell, writtenRow}) => copy->addWrite(writtenCell, writtenRow))
    copy->Null.make
  | None => Null.null
  }

let writtenIn = ({writes}: run, cell) =>
  switch writes->Null.toOption {
  | Some(writes) =>
    switch writes->findWrite(cell) {
    | Some({writtenRow}) => Some(writtenRow)
    | None => None
    }
  | None => None
  }

// Whether what the run asks for may still be brought for it.
let isGoingOn = (run: run) =>
  switch run.status {
  | Running | Stopping(_) => true
  | Stopped(_) | Done | Failed(_) | Stored | Dropped => false
  }

let isNeverStored = ({storing}: run) =>
  switch storing {
  | Never => true
  | IfItWaitsForNothing | WhateverItWaitsFor => false
  }

// It waited for something, or some of what it did may be up to timing for another reason.
let neverStore = (run: run) =>
  switch run.storing {
  | IfItWaitsForNothing => run.storing = Never
  | WhateverItWaitsFor | Never => ()
  }

// What `context.isPreload` reads in the run. It is false only in a run that is stored,
// whatever it waits for from there on: what follows happens once per event.
let readIsPreload = (run: run) =>
  switch run.isPreload {
  | Some(isPreload) => isPreload
  | None =>
    let {event} = run
    let isPreload = switch run.storing {
    | WhateverItWaitsFor => false
    | Never => true
    | IfItWaitsForNothing => !run.isAtTurn || (event.runs === 1 && event.handler->mayMiss)
    }
    run.isPreload = Some(isPreload)
    run.storing = isPreload ? Never : WhateverItWaitsFor
    isPreload
  }

// Prints the line, or holds it until its run is stored. The lines of a run that isn't are
// of the run after it to print.
let print = (run: run, line: unit => unit) =>
  switch run.status {
  | Stored => line()
  // Only the run in which `isPreload` is true does what it left going.
  | Dropped if run.isPreload === Some(true) && !run.hasMissed => line()
  | Dropped | Stopped(_) => ()
  | Running | Stopping(_) | Done | Failed(_) =>
    let {event} = run
    if run.isAtTurn || !(run->isNeverStored) {
      run.linesMade = run.linesMade + 1
      if run.linesMade <= event.linesPrinted {
        ()
      } else if event.isStuck {
        event.linesPrinted = run.linesMade
        line()
      } else {
        run.lines = run.lines->push(line)
      }
    }
  }

let printHeldLines = (run: run) => {
  run.lines->forEach(line => line())
  run.lines = Null.null
  run.event.linesPrinted = Math.Int.max(run.event.linesPrinted, run.linesMade)
}

// Runs `apply` once the run is stored, now if it is.
let onStored = (run: run, apply: unit => unit) =>
  switch run.status {
  | Stored => apply()
  | Dropped | Stopping(_) | Stopped(_) => ()
  | Running | Done | Failed(_) => run.onStored = run.onStored->push(apply)
  }

// The run made a promise that was rejected, and nobody handles it. Returns whether that is
// none of the indexer's: the run is not stored then, and the one that is meets it again.
let absorbRejection = (run: run) =>
  if run.status === Stored || (run.isAtTurn && !(run->isNeverStored)) {
    false
  } else {
    run->neverStore
    true
  }
