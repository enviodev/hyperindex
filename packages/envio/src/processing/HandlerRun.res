// The types of a run of a handler for an event, and of the rows, filters and outputs it finds.
// Rust plans the runs (`cli/src/engine/run_planner`). Nothing a run does shows outside before Rust
// tells that its event is stored.

// What a handler run handles: an item of a batch, or the rollback of a chain for
// `indexer.onRollback`.
type subject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t, handler: Internal.onRollbackHandler, rollback: Internal.rollback})

// Null for a row that is deleted or never was there.
type row = Null.t<Internal.entity>

type status =
  | Running
  // It asked for something that isn't at hand, or read too much. Its event runs again.
  | Aborted
  | Over
  | Failed(exn)
  // It counts, and its event is stored.
  | Stored
  // Another run took its place, or its event isn't to be handled.
  | Dropped

type rec table = {
  tableNumber: int,
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  toEntity: EntityBuilder.t,
  // By row key.
  mutable cells: Map.t<string, cell>,
  // The cells that stand for a filter, by its text, and those of them whose matches are known.
  mutable filters: Map.t<string, cell>,
  mutable knownFilters: Null.t<knownFilters>,
  // Of the rows that weren't at hand lately, the share that Rust had in memory, and how many reads
  // there were of any.
  mutable foundShare: float,
  mutable readsNotAtHand: int,
}

// A row, with the version that the latest run left or that Rust told. Or a filter.
and cell = {
  table: table,
  key: string,
  id: EntityId.t,
  // None until Rust told it.
  mutable number: option<int>,
  // The last hand-over that names it by its id, and its place among the names.
  mutable namedIn: int,
  mutable namedAt: int,
  mutable isAtHand: bool,
  mutable row: row,
  // The position of the event that left the row. 0 if it came from Rust.
  mutable leftAt: float,
  filter: Null.t<filter>,
}

and filter = {
  parsed: EntityFilter.t,
  matches: EntityFilter.matcher,
  conditions: array<LoadCondition.t>,
  // The number of its kind: filters of a kind only differ in their values.
  kind: int,
  // The rows at hand that match. If `isKnown`, no other row matches.
  mutable matching: Set.t<cell>,
  mutable isKnown: bool,
  // The last event that Rust told which rows match, or 0.
  mutable toldTo: float,
}

// The filters of a table whose matches are known, arranged so that a row is compared with few.
and knownFilters = {byField: array<filteredField>, others: array<cell>}

// Filters that name the values of a single field.
and filteredField = {
  fieldName: string,
  keyOf: unknown => unknown,
  byValue: Map.t<unknown, array<cell>>,
}

// An effect call is shared by the runs that asked for it, so it is told by the
// run that triggered it.
type effectRun = {
  // Of that run.
  makeLogger: unit => Logger.t,
  effectName: string,
  // An effect this one called aborted during its attempt, so the attempt's
  // output is discarded even if the function caught the abort and returned.
  mutable sawAbort: bool,
}

// All calls of an effect with the same input. The output never changes once it is there.
type rec call = {
  callNumber: int,
  outputs: EffectState.effectOutputs,
  cacheKey: string,
  input: Internal.effectInput,
  // The event whose handler called it first.
  calledFor: subject,
  mutable hasOutput: bool,
  mutable output: Internal.effectOutput,
  // The output is stored, or is with the next batch.
  mutable isStored: bool,
  // A stored event made the call and may not have waited for the output, which its handler may
  // still use after a rollback.
  mutable isLeftByStored: bool,
  // The last event that used it or asked for it, itself or through another effect.
  mutable usedAt: float,
  // Where the event is with which the output was stored.
  mutable storedAt: option<(ChainId.t, ChangeBlock.t)>,
  // The latest attempt, and what it failed with.
  mutable attempt: Null.t<attempt>,
  mutable error: option<exn>,
  mutable awaitedBy: array<awaitingAttempt>,
  // For handlers that didn't wait for the output and do something with it once it comes.
  mutable late: Null.t<lateOutput>,
}

and attempt = {
  number: int,
  ofCall: call,
  effectRun: effectRun,
  // The calls it made.
  uses: array<call>,
  // Nobody waits for it any more.
  mutable isOver: bool,
}

and lateOutput = {
  awaitedLate: promise<Internal.effectOutput>,
  giveLate: Internal.effectOutput => unit,
  refuseLate: exn => unit,
}

and awaitingAttempt = {
  waits: attempt,
  give: Internal.effectOutput => unit,
  refuse: exn => unit,
}

// What a run asked for.
type askedFor = Cell(cell) | OutputOf(call)

type found = Row(row) | Matching(array<cell>) | Outcome(result<Internal.effectOutput, exn>)

// What a run is for, and which rows it sees.
// The events of one handler.
type handlerUse = {
  // What they count for in metrics.
  stat: option<HostState.handlerStat>,
  // How many of them in a row, by now, found all that their first run asked for at hand.
  mutable eventsSinceMiss: int,
  // The share of its events lately whose first run was early and got stored.
  mutable shareOfEarlyRunsKept: float,
}

type rec runKind =
  // It runs on the rows at hand, which events after its own may have left. Rust hears of all it
  // reads, and tells whether it counts.
  | Early
  // The next of a stretch in order: it counts if it ends by itself and finds every row, so
  // Rust hears of no more than that.
  | InOrder
  // It sees these rows alone, as every event before its own left them, and is aborted at any
  // other. Or it gets an answer to whatever else it asks for.
  | OnOwnRows({rows: Map.t<cell, row>, awaitsAnswers: bool})
  // For a handler that reads `context.isPreload`: it only finds out what the event needs, and
  // awaits it. Rust hears of what it looks up.
  | Preload
  // The run after that, which counts and is never aborted. It awaits what isn't at hand.
  | OnceInOrder

and run = {
  event: event,
  hostState: HostState.t,
  mutable status: status,
  mutable kind: runKind,
  // Every event before its own was done when it started.
  isAtTurn: bool,
  // Whether the handler read `context.isPreload` as true, or as false.
  mutable toldIsPreload: bool,
  mutable toldItCounts: bool,
  // It asked for a row that isn't at hand.
  mutable hasMissed: bool,
  mutable hasReadTooMuch: bool,
  mutable readsCount: int,
  // For each filter Rust told it of, the rows that match as the events before its own left them.
  mutable ownFilters: Null.t<Map.t<cell, array<cell>>>,
  // It made a call whose output wasn't there. From then on it gets other outputs only once it was
  // seen whether the run waits for that one, to keep the order of its branches.
  mutable lacksOutput: bool,
  // It waited for something that wasn't at hand, and whether that were rows.
  mutable hasWaited: bool,
  mutable hasWaitedForRows: bool,
  // The last hand-over that tells what it waits for. -1 for none.
  mutable lastHandOverThatLooksUp: int,
  // It gets the rows it waits for no sooner than the outputs. That ends once it went on without
  // them, as with `Promise.race`, because it may have given up on an effect.
  mutable holdsForOutputs: bool,
  // Storage refused a read at the turn of its event. That fails the batch, even if the handler
  // catches the error.
  mutable refusedRead: option<exn>,
  // What it waits for, in the order it asked. The array is replaced and never changed.
  mutable asked: array<asked>,
  // The round that what it asks for now belongs to, and whether more of that may come. See
  // `RunAsks`.
  mutable round: int,
  mutable asksMade: int,
  mutable isRoundOpen: bool,
  // Its burst ended without anything missing, so its handler waits for something other than
  // `context`, such as a timer. For a run that awaits answers it may also be one of those.
  mutable awaitsOwnWork: bool,
  mutable isEndOfBurstWatched: bool,
  // Each row as it left it last.
  mutable writes: Null.t<Map.t<cell, row>>,
  // For a run in order, the outputs it used.
  mutable outputsUsed: Null.t<array<call>>,
  // What to do once it is stored, in order.
  mutable onStored: Null.t<array<unit => unit>>,
  // Its log lines that aren't printed yet, and how many it logged.
  mutable lines: Null.t<array<unit => unit>>,
  mutable linesMade: int,
  // How often it used `context` after it ended, and was refused.
  mutable refusals: int,
  startedAt: Clock.timeRef,
}

and asked = {
  askedFor: askedFor,
  // Lower rounds are answered first. See `RunAsks`.
  inRound: int,
  // How many times the run asked for something before this. An output counts from when it was
  // called for, though the run may await it later.
  asksBefore: int,
  // It had written the row itself.
  isOwnWrite: bool,
  // The hand-over that tells Rust that the run asks for it.
  mutable toldInHandOver: int,
  mutable answered: option<found>,
  // What else the run asked for doesn't wait for this one, because an effect may never end.
  mutable goesOnWithoutTheOthers: bool,
  answer: found => unit,
}

and event = {
  subject: subject,
  handler: handlerUse,
  // Its place among all the events of this start of the indexer.
  position: float,
  // The last of the items that Rust handed over at once. A batch may end after it.
  isLastOfChunk: bool,
  // The latest run.
  mutable run: Null.t<run>,
  // A preload run started since all started over.
  mutable hadPreload: bool,
  mutable runs: int,
  // JavaScript started it before its turn, without being told.
  mutable isStartedEarly: bool,
  // How many runs that were to count didn't.
  mutable repeatedRuns: int,
  // It has waited at the front for long: its lines print as they come.
  mutable isStuck: bool,
  // How many of its log lines are printed. Another run of it logs the same ones first, which aren't
  // printed again.
  mutable linesPrinted: int,
  // The errors of the calls of effects that failed for good at its turn. Its runs get them.
  mutable failedCalls: Null.t<Map.t<call, exn>>,
}

let isInOrder = ({kind}: run) =>
  switch kind {
  | InOrder | OnceInOrder => true
  | Early | OnOwnRows(_) | Preload => false
  }

let awaitsAnswers = ({kind}: run) =>
  switch kind {
  | Preload | OnceInOrder | OnOwnRows({awaitsAnswers: true}) => true
  | Early | InOrder | OnOwnRows(_) => false
  }

let ownRows = ({kind}: run) =>
  switch kind {
  | OnOwnRows({rows}) => Some(rows)
  | Early | InOrder | Preload | OnceInOrder => None
  }

let chainIdOf = (subject: subject) =>
  switch subject {
  | Item(item) => item->Internal.getItemChainId
  | Rollback({chainId}) => chainId
  }

// What the changes of its handler belong to: its block, or the diff of the rollback.
let blockOf = (subject: subject): ChangeBlock.t =>
  switch subject {
  | Item(item) => Block(item->Internal.getItemBlockNumber)
  | Rollback(_) => RollbackDiff
  }

let loggerFor = (hostState, subject: subject) =>
  switch subject {
  | Item(item) => hostState->HostState.loggerForItem(item)
  | Rollback({chainId}) =>
    (hostState->HostState.getChain(~chainId)).logger->Logger.withFields({"handler": "onRollback"})
  }

let logger = ({event: {subject}, hostState}: run) => hostState->loggerFor(subject)

let print = (run: run, line: unit => unit) =>
  switch run.status {
  | Stored => line()
  // What such a run left going may be there in no other run, so its lines are printed.
  | Dropped if run.toldIsPreload && !run.hasWaited => line()
  | Aborted | Dropped => ()
  | Running | Over | Failed(_) =>
    let {event} = run
    run.linesMade = run.linesMade + 1
    if run.linesMade <= event.linesPrinted {
      ()
    } else if event.isStuck {
      event.linesPrinted = run.linesMade
      line()
    } else {
      switch run.lines->Null.toOption {
      | Some(lines) => lines->Array.push(line)->ignore
      | None => run.lines = [line]->Null.make
      }
    }
  }

let printHeldLines = (run: run) => {
  switch run.lines->Null.toOption {
  | Some(lines) =>
    run.lines = Null.null
    lines->Array.forEach(line => line())
  | None => ()
  }
  run.event.linesPrinted = Math.Int.max(run.event.linesPrinted, run.linesMade)
}

let leaveBehind = (run: run, status) => {
  run.status = status

  // Other code may wait for its promise to end, so nothing it waits for stays open.
  let {asked} = run
  if asked->Utils.Array.notEmpty {
    run.asked = []
    asked->Array.forEach(({answer}) => answer(Outcome(Error(PreloadAbort.error))))
  }
}

let drop = (run: run) => {
  run->leaveBehind(Dropped)
  run.lines = Null.null
  run.onStored = Null.null
  run.writes = Null.null
}

let onStored = (run: run, apply) =>
  switch run.onStored->Null.toOption {
  | Some(applied) => applied->Array.push(apply)->ignore
  | None => run.onStored = [apply]->Null.make
  }

let applyStored = (run: run) =>
  switch run.onStored->Null.toOption {
  | Some(applied) =>
    run.onStored = Null.null
    applied->Array.forEach(apply => apply())
  | None => ()
  }

// A handler that tries `context` again after each refusal would never end. After so many it gets a
// promise that stays open.
let maxRefusals = 100

// A promise that the run made was rejected, and nobody handles that. Returns whether to ignore it.
// It only stops the indexer if the run counts, which isn't known before it is stored.
let absorbRejection = (run: run, exn) =>
  switch run.status {
  | Stored => false
  | Running | Over =>
    // If the run turns out to count, the rejection happens again with the lines it logged.
    run->print(() => Promise.reject(exn)->ignore)
    true
  | Aborted | Failed(_) | Dropped => true
  }
