// The state of `RunLoop`: the events to handle, the rows and filters at hand, and what is to be
// handed over to Rust. What front, settled and version mean is at the top of
// `cli/src/engine/event_runs.rs`. A burst is all that a run does until no microtask is left.

open HandlerRun

// The rows of one entity that runs left since the last hand-over, to be staged for it.
type writtenRows = {
  writtenEntity: Internal.entityConfig,
  writers: array<StagedRows.writer>,
  mutable writtenCells: array<cell>,
  mutable left: array<row>,
}

type chunk = {
  // A later chunk has a higher number, whatever its chain.
  chunkNumber: int,
  chainId: ChainId.t,
  items: array<Internal.item>,
}

type batch = {
  // The position after its last event.
  end: float,
  resolve: unit => unit,
  reject: exn => unit,
}

// A message of Rust, and how many of its runs were started.
type takenMessage = {message: Runtime.runHandlers, mutable at: int}

// The cells a hand-over names, which Rust answers with their numbers. The numbers of those before
// `keptFrom` are of no use, because all numbers were let go of since.
type named = {namedCells: array<cell>, mutable keptFrom: int}

// Events that ran in order from the one at `from` on, and that Rust hasn't heard of, with the cells
// of the rows they left.
type stretch = {
  mutable from: float,
  mutable changed: array<cell>,
  // The outputs they used and that aren't stored yet, each with the first event that did.
  used: Map.t<call, float>,
}

type effectCalls = {effectNumber: int, mutable byKey: Map.t<string, call>}

type abort = {promise: promise<unknown>, reject: exn => unit}

type t = {
  runtime: HandlerRuntime.t,
  // Null until `RuntimeHost` sets it: making the context takes the loop.
  mutable context: Internal.handlerContext,
  entityWriters: int => array<StagedRows.writer>,
  // How often it started over. What Rust answers to an earlier epoch is of no use.
  mutable epoch: int,
  // The events that aren't stored, from the one at `front` on. First come those of the running
  // batch, then those of `chunks`.
  mutable events: array<event>,
  mutable front: float,
  mutable chunks: array<chunk>,
  mutable batch: option<batch>,
  tables: array<table>,
  tableOf: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  mutable cellsByNumber: Map.t<int, cell>,
  mutable messages: array<takenMessage>,
  mutable nextEventInOrder: float,
  // The first event that never ran and that no later one passed over, and the last that may start
  // early.
  mutable firstNeverStarted: float,
  mutable mayStartUntil: float,
  // For handlers that read `context.isPreload`: the first event that may need a preload run.
  mutable nextEventToPreload: float,
  // Hand-overs are named by their number, and -1 stands for none.
  mutable lastHandOverThatForgotRows: int,
  // No new event starts before Rust has heard of it: a run in it replaced a row that a later event
  // had left by an older version, or Rust wanted the events to run in order meanwhile.
  mutable lastHandOverThatHoldsBackNewEvents: int,
  // How many hand-overs Rust had taken in when it sent its last message.
  mutable handOversRustHadTaken: int,
  // Since all rows were let go of, rows may be missing that events left and that aren't stored.
  // Memory may have older versions of them until the front is here.
  mutable frontFromWhichMemoryIsRight: float,
  // For preload runs: what the ones before them wrote, as each row was left last, with the position
  // of the event that did.
  rowsPreloadsLeft: Map.t<cell, (row, float)>,
  // By the event's config, or else by the function.
  handlers: Map.t<unknown, handlerUse>,
  // Some run read `context.isPreload`, though no handler source names it. Every event starts over.
  mutable foundIsPreload: bool,
  // One in so many new events starts early. Rust names the others later.
  mutable eventsPerProbe: float,
  mutable stretch: Null.t<stretch>,
  // What the run in order that is under way read. Rust only hears of it if the run may not count.
  reads: array<cell>,
  // Tells of anything other than events that ran to their end one after another.
  mutable lastHandOverOutOfOrder: int,
  // Tells of a run that isn't part of a stretch, such as one that ended after others had started.
  mutable lastHandOverWithRuns: int,
  // Some store needs what each block left, and not only the last version of a row in the batch.
  mutable keepsBlocks: bool,
  // When a store refuses a row, all events that have run by then start again. Before this position,
  // each run checks its own rows, so that the event that left the row fails. That takes several
  // times as long, so later events don't check.
  mutable checksRowsBefore: float,
  // Runs read by filters. Only then are the rows they leave noted until Rust has heard of them.
  mutable usesFilters: bool,
  mutable leftSince: array<KnownFilters.left>,
  // --- To hand over. ---
  mutable log: Uint32Array.t,
  mutable logLength: int,
  // Positions in the log count from the first, and the second is the event it is about right now.
  mutable logCountsFrom: float,
  mutable logIsAbout: float,
  mutable handOvers: int,
  mutable named: named,
  written: Map.t<Internal.entityConfig, writtenRows>,
  mutable addedTables: array<Runtime.rowTable>,
  // The number of each kind of filter, by the name metrics have for it.
  filterKinds: Map.t<string, int>,
  mutable addedKinds: array<Runtime.filterKind>,
  // --- Calls of effects. ---
  callsOf: Map.t<EffectState.effectOutputs, effectCalls>,
  // By their number.
  effects: array<EffectState.effectOutputs>,
  mutable callsByNumber: Map.t<int, call>,
  mutable nextCall: int,
  mutable addedEffects: array<Runtime.effectToCall>,
  // The effects of the last calls made, up to the one before `nextCall`.
  mutable addedCalls: array<int>,
  // These three are as in `HandedOver` in Rust.
  mutable awaitedOutputs: array<int>,
  mutable callsOver: array<int>,
  mutable isWakeAsked: bool,
  mutable outputsLetGoOf: array<int>,
  // The names of each hand-over that Rust hasn't answered yet, the oldest first.
  mutable unnumbered: array<named>,
  // --- The run under way, until its burst is over. ---
  mutable current: Null.t<run>,
  mutable isTickAsked: bool,
  // There is nothing to do until a message or an answer comes.
  mutable isIdle: bool,
  // The event at the front waits for storage, an effect or its handler, and not for Rust to plan.
  mutable isFrontWaiting: bool,
  mutable turnedAt: Clock.timeRef,
  // Since when there was nothing to do, and how long the running batch waited in total.
  mutable idleSince: Clock.timeRef,
  mutable secondsWaited: float,
  mutable stuckTimer: Null.t<Clock.timer>,
  // The runs that wait for answers.
  mutable awaiting: array<run>,
  // The promise given for everything that isn't there in this turn of the event loop. It rejects.
  mutable abort: Null.t<abort>,
}

@set external setLength: (array<'a>, int) => unit = "length"

let clock = (loop: t) => loop.runtime.hostState->HostState.clock

// For handlers that read `context.isPreload`, early runs only find out what an event needs. The run
// that counts comes at the turn of the event, and is never aborted.
let readsIsPreload = (loop: t) => loop.runtime.readsIsPreload

// After so many events in a row whose rows and outputs were all at hand, the next ones of the
// handler need no preload run. Handlers are told apart, because one that seldom runs may miss
// something each time.
let eventsToSkipPreload = 64

let needsPreload = ({hadPreload, handler}: event) =>
  !hadPreload && handler.eventsSinceMiss < eventsToSkipPreload

// How much one event counts in a handler's `shareOfEarlyRunsKept`.
let weightOfOneEarlyRun = 0.02

let shareWorthStartingEarly = 0.5

// After so many events in a row that missed nothing. A handler that misses something more often
// gains from finding that out early, though most of its early runs are of no use otherwise.
// The fuzz test changes it.
let eventsToLeaveForTheirTurn = ref(256)

let eventsPerTrial = 16

// Whether to leave the event for its turn. Its handler lately had all it asked for at hand, and most
// of its early runs were of no use, because earlier events changed what they had read. One in so many
// starts all the same, to notice when that changes.
let isLeftForItsTurn = ({handler: {eventsSinceMiss, shareOfEarlyRunsKept}, position}: event) =>
  eventsSinceMiss >= eventsToLeaveForTheirTurn.contents &&
  shareOfEarlyRunsKept < shareWorthStartingEarly &&
  mod(position->Float.toInt, eventsPerTrial) !== 0

let eventAt = (loop: t, position) => loop.events->Array.get((position -. loop.front)->Float.toInt)

// The events of a rollback come first in a batch.
let isAfterRollback = ({events}: t) =>
  switch events->Array.get(0) {
  | Some({subject: Rollback(_)}) => true
  | Some({subject: Item(_)}) | None => false
  }

// The first event whose run that counts isn't over. Only runs of `onRollback` go on side by side,
// so for all others that is the last one that started, or the next.
let ranUntil = ({nextEventInOrder, front} as loop: t) => {
  let until = ref(loop->isAfterRollback ? front : Math.max(front, nextEventInOrder -. 1.))
  while (
    until.contents < nextEventInOrder &&
      switch loop->eventAt(until.contents)->Option.flatMap(({run}) => run->Null.toOption) {
      | Some({status: Running | Failed(_)}) => false
      | _ => true
      }
  ) {
    until := until.contents +. 1.
  }
  until.contents
}

// Handlers of `onRollback` end before any other handler starts. They only read, so those of one
// chain don't wait for those of another.
let waitsForRollback = (loop: t, position) =>
  loop->isAfterRollback && {
      let chainId = switch loop->eventAt(position) {
      | Some({subject: Rollback({chainId})}) => Some(chainId)
      | Some({subject: Item(_)}) | None => None
      }
      loop.events->Array.some(event =>
        switch event {
        | {subject: Rollback({chainId: of_}), run} =>
          event.position < position &&
          (chainId === None || chainId === Some(of_)) &&
          switch run->Null.toOption {
          | Some({status: Over | Stored, kind}) if kind !== Preload => false
          | _ => true
          }
        | {subject: Item(_)} => false
        }
      )
    }
