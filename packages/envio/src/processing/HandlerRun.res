// One run of a handler for an event, of those Rust plans (`cli/src/engine/run_planner`),
// and the rows it finds. Nothing a run does shows before Rust tells that its event is stored.

// What a handler run handles: an item of a batch, or the rollback of a chain for
// `indexer.onRollback`.
type subject =
  | Item(Internal.item)
  | Rollback({chainId: ChainId.t, handler: Internal.onRollbackHandler, rollback: Internal.rollback})

// None there is.
type row = Null.t<Internal.entity>

type status =
  | Running
  // It asked for a row that isn't at hand. Its event runs again once that is there.
  | Aborted
  | Over
  | Failed(exn)
  // It is what counts.
  | Stored
  // Another run took its place, or its event isn't to be handled.
  | Dropped

type rec table = {
  // As Rust names it.
  tableNumber: int,
  entityConfig: Internal.entityConfig,
  scope: Internal.chainScope,
  toEntity: EntityBuilder.t,
  // By row key.
  mutable cells: Map.t<string, cell>,
  // Those that stand for a filter, by its text, and of those the ones whose matches are at
  // hand.
  mutable filters: Map.t<string, cell>,
  mutable knownFilters: Null.t<knownFilters>,
  // The share of rows not at hand that Rust had in memory lately, and how often one wasn't.
  mutable foundShare: float,
  mutable readsNotAtHand: int,
}

// A row at hand: of all versions the runs so far left, the one of the last. Or a filter.
and cell = {
  table: table,
  key: string,
  id: EntityId.t,
  // As Rust names it. None until it told.
  mutable number: option<int>,
  // Where the hand-over `namedIn` names it by its id.
  mutable namedIn: int,
  mutable namedAt: int,
  mutable isAtHand: bool,
  mutable row: row,
  // The position of the event that left it. 0 where it came from Rust.
  mutable leftAt: float,
  filter: Null.t<filter>,
}

and filter = {
  parsed: EntityFilter.t,
  matches: EntityFilter.matcher,
  conditions: array<LoadCondition.t>,
  // Of those that differ in their values alone, as Rust numbers them.
  kind: int,
  // The rows at hand that match. No other row does once it is known.
  mutable matching: Set.t<cell>,
  mutable isKnown: bool,
  // The first event told which do.
  mutable toldTo: float,
}

// For a row to be compared with few of them.
and knownFilters = {byField: array<filteredField>, others: array<cell>}

// The filters that name the values a field is to be equal to.
and filteredField = {
  fieldName: string,
  keyOf: unknown => unknown,
  byValue: Map.t<unknown, array<cell>>,
}

// A call of an effect, of all calls with that input. An output never changes once it is there.
type rec call = {
  // As Rust names it.
  callNumber: int,
  outputs: EffectState.effectOutputs,
  cacheKey: string,
  input: Internal.effectInput,
  // The one whose handler called first.
  calledFor: subject,
  mutable hasOutput: bool,
  mutable output: Internal.effectOutput,
  // Rust knows all about what is to be stored of it.
  mutable isStored: bool,
  // An event stored called it and may have gone on without: its output is of use to that one
  // even after a rollback.
  mutable isLeftByStored: bool,
  // The last event a run of which used it or asked for it.
  mutable usedAt: float,
  // Where the last event stored that used it is.
  mutable storedAt: option<(ChainId.t, ChangeBlock.t)>,
  // The latest.
  mutable attempt: Null.t<attempt>,
  // What that failed with.
  mutable error: option<exn>,
  mutable awaitedBy: array<awaitingAttempt>,
  // For handlers that go on without the output, and do something with it once it comes.
  mutable late: Null.t<lateOutput>,
}

and attempt = {
  number: int,
  ofCall: call,
  effectRun: EffectState.effectRun,
  // What it called.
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

type handlerUse = {
  stat: option<HostState.handlerStat>,
  // How many events in a row found at hand all their first run asked for.
  mutable eventsSinceMiss: int,
}

type rec run = {
  event: event,
  hostState: HostState.t,
  mutable status: status,
  // The next of a stretch in order: it counts if it ends by itself and finds every row, so
  // Rust hears of no more than that.
  mutable isInOrder: bool,
  // Every event before its own was handled as it started.
  isAtTurn: bool,
  // It only finds out what the event needs, for a handler that reads `context.isPreload`:
  // another run follows. Rust hears of what it looks up.
  mutable isPreload: bool,
  // The handler read `context.isPreload`, and what it was.
  mutable toldIsPreload: bool,
  mutable toldItCounts: bool,
  // It asked for a row that isn't at hand.
  mutable hasMissed: bool,
  mutable hasReadTooMuch: bool,
  mutable readsCount: int,
  // All it sees, where that isn't whatever is at hand: each row as every event before left it.
  // Such a run awaits answers.
  ownRows: Null.t<Map.t<cell, row>>,
  // The rows that match what its event filtered by before, as every event before left them.
  mutable ownFilters: Null.t<Map.t<cell, array<cell>>>,
  // It gets an answer to all else it asks for.
  mutable awaitsAnswers: bool,
  // It called for an output that wasn't there. In one that awaits answers, those there come no
  // sooner than that.
  mutable lacksOutput: bool,
  // It went on once it got what wasn't at hand, and whether that were rows.
  mutable hasWaited: bool,
  mutable hasWaitedForRows: bool,
  // The last hand-over that tells what a run looks up. -1 for none.
  mutable lookedUpIn: int,
  // Its rows come no sooner than its outputs. A run that goes on by itself may have given up
  // on an effect, as `Promise.race` does.
  mutable holdsForOutputs: bool,
  // Storage refused what it asked for at its event's turn, which fails the batch whatever the
  // handler makes of it.
  mutable refusedRead: option<exn>,
  // What it waits for, in order. Never changed in place.
  mutable asked: array<asked>,
  // Of what it asks for now, and whether more of that round may come.
  mutable round: int,
  mutable asksMade: int,
  mutable isRoundOpen: bool,
  // Nothing of it was left to do, and it waits for something of its own.
  mutable goesOnByItself: bool,
  mutable isBurstWatched: bool,
  // Of each row the last.
  mutable writes: Null.t<Map.t<cell, row>>,
  // The outputs it used, if it is in order.
  mutable outputsUsed: Null.t<array<call>>,
  // What is to happen once it is stored, in order.
  mutable onStored: Null.t<array<unit => unit>>,
  // Its log lines.
  mutable lines: Null.t<array<unit => unit>>,
  mutable linesMade: int,
  // How often it was refused `context` since it ended.
  mutable refusals: int,
  startedAt: Clock.timeRef,
}

and asked = {
  askedFor: askedFor,
  // Those of a lower round are answered first: the branches of the run go on in the order
  // they would with everything at hand.
  inRound: int,
  // How many asks the run made before this one. It may await an output later.
  asksBefore: int,
  // It had written the row itself.
  isOwnWrite: bool,
  // The hand-over that tells Rust of it.
  mutable askedIn: int,
  mutable answered: option<found>,
  // The others go on without: an effect may never end.
  mutable isAlone: bool,
  answer: found => unit,
}

and event = {
  subject: subject,
  handler: handlerUse,
  // Its place among all the events of this start of the indexer.
  position: float,
  // The last of the items handed over at once, which are stored together.
  isLastOfChunk: bool,
  // The latest.
  mutable run: Null.t<run>,
  // A preload run started since all started over.
  mutable hadPreload: bool,
  // How many runs that were to count didn't.
  mutable repeatedRuns: int,
  // It has waited at the front for long: its lines print as they come.
  mutable isStuck: bool,
  // How many of its log lines are printed: its next run makes the same first.
  mutable linesPrinted: int,
  // What calls of effects failed with at its turn. A run of it gets that in place of an output.
  mutable failedCalls: Null.t<Map.t<call, exn>>,
}

let chainIdOf = (subject: subject) =>
  switch subject {
  | Item(item) => item->Internal.getItemChainId
  | Rollback({chainId}) => chainId
  }

// What the changes of its handler belong to: the block, or the rollback's diff.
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
  // Only the run in which `context.isPreload` is true does what it left going.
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

  // Others may wait for it to be over.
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

// What so many events in a row that miss nothing show: their handler finds all it asks for at
// hand, and needs no preload run.
let eventsToTrustHandler = 64

let needsPreload = ({hadPreload, handler}: event) =>
  !hadPreload && handler.eventsSinceMiss < eventsToTrustHandler

// Has it done once the run is stored.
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

// A run that tries again after each refusal hears of so many. Then it only waits, and is let
// go of.
let maxRefusals = 100

// The run made a promise that was rejected, and nobody handles it. Returns whether that is
// none of the indexer's: a run that isn't stored tells nothing for sure.
let absorbRejection = (run: run, exn) =>
  switch run.status {
  | Stored => false
  | Running | Over =>
    // Not known yet to count: if it does, this is the indexer's after all.
    run->print(() => Promise.reject(exn)->ignore)
    true
  | Aborted | Failed(_) | Dropped => true
  }
