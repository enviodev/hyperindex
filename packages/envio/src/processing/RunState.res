// What the runs Rust plans go on with: the events, the rows and filters at hand, and what Rust
// is yet to hear.

open HandlerRun

// The rows of one entity that the runs since the last hand-over left, as they are staged.
type writtenRows = {
  writtenEntity: Internal.entityConfig,
  writers: array<StagedRows.writer>,
  mutable writtenCells: array<cell>,
  mutable left: array<row>,
}

type chunk = {
  // Those that come later have higher ones, whatever their chain.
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

// Runs to do, or what comes with them.
type told = {message: Runtime.runHandlers, mutable at: int}

// The rows a hand-over names. The numbers of those before `keptFrom` are of no use: rows were
// let go of since.
type named = {namedCells: array<cell>, mutable keptFrom: int}

// Events run in order that Rust hasn't heard of, from the one at `from` on, and the rows they
// left.
type stretch = {
  mutable from: float,
  mutable changed: array<cell>,
  // The outputs those used Rust is to have stored, each with the first event that did.
  used: Map.t<call, float>,
}

type effectCalls = {effectNumber: int, mutable byKey: Map.t<string, call>}

type abort = {promise: promise<unknown>, reject: exn => unit}

type t = {
  runtime: HandlerRuntime.t,
  // Set by `HandlerContext`, which finds the rows of the loop.
  mutable context: Internal.handlerContext,
  entityWriters: int => array<StagedRows.writer>,
  // Counts how often it started over: what Rust answered before is of no use after.
  mutable epoch: int,
  // Those not stored, from the one at `front` on: of the running batch, then of `chunks`.
  mutable events: array<event>,
  mutable front: float,
  mutable chunks: array<chunk>,
  mutable batch: option<batch>,
  tables: array<table>,
  tableOf: Map.t<Internal.entityConfig, Map.t<Internal.chainScope, table>>,
  mutable cellsByNumber: Map.t<int, cell>,
  mutable told: array<told>,
  // The first event that never ran, and up to where those may run.
  mutable nextFresh: float,
  // Unless in order.
  mutable mayStartUntil: float,
  // For handlers that read `context.isPreload`: the first event that may need a preload run,
  // the last hand-over that let go of rows, and the event before which all have to be stored
  // for the rows Rust has in memory to be the right ones since.
  mutable nextPreload: float,
  mutable forgottenIn: int,
  // The last hand-over that tells of a run that put back a row a later event had left.
  mutable rowsPutBackIn: int,
  // How many hand-overs Rust had taken as it told last.
  mutable heardOf: int,
  mutable forgottenUntil: float,
  // How many events in a row, by now, found all that their first run asked for at hand.
  mutable eventsSinceMiss: int,
  // Some run read `context.isPreload`, which no source told. Every event starts over.
  mutable foundIsPreload: bool,
  mutable stretch: Null.t<stretch>,
  // What the run in order that goes on read, in case it won't count.
  reads: array<cell>,
  // The last hand-over that tells of anything but events run to their end one after another.
  mutable irregularIn: int,
  // Some store keeps what every block left.
  mutable keepsBlocks: bool,
  // Once a run left a row no store takes, those of all events that had run start again, and each
  // tells of what it wrote whether they do: the one that did is to fail. That takes several times
  // as long, so the events after them don't.
  mutable checksRowsBefore: float,
  // Runs read by filters, so what they leave is noted until Rust knows: with the hand-over that
  // tells of it.
  mutable usesFilters: bool,
  mutable leftSince: array<KnownFilters.left>,
  // --- To hand over. ---
  mutable log: Uint32Array.t,
  mutable logLength: int,
  // What positions in it count from, and the event it told of last.
  mutable logFrom: float,
  mutable logOf: float,
  mutable handOvers: int,
  mutable named: named,
  written: Map.t<Internal.entityConfig, writtenRows>,
  mutable addedTables: array<Runtime.rowTable>,
  // By the operation that names them in metrics.
  filterKinds: Map.t<string, int>,
  mutable addedKinds: array<Runtime.filterKind>,
  // --- Calls of effects. ---
  callsOf: Map.t<EffectState.effectOutputs, effectCalls>,
  // As Rust numbers them.
  effects: array<EffectState.effectOutputs>,
  mutable callsByNumber: Map.t<int, call>,
  mutable nextCall: int,
  mutable addedEffects: array<Runtime.effectToCall>,
  // The effect of each of the last calls, up to `nextCall`.
  mutable addedCalls: array<int>,
  // See `HandedOver` in Rust.
  mutable awaitedOutputs: array<int>,
  mutable callsOver: array<int>,
  mutable isWakeAsked: bool,
  mutable outputsLetGoOf: array<int>,
  // What Rust is yet to number, by hand-over.
  mutable unnumbered: array<named>,
  // --- The run that goes on now, until no microtask is left that could be its. ---
  mutable current: Null.t<run>,
  mutable isTickAsked: bool,
  // Nothing to do until something comes.
  mutable isIdle: bool,
  // Not for Rust to plan, but for storage, an effect or something of its handler's own.
  mutable isFrontWaiting: bool,
  mutable turnedAt: Clock.timeRef,
  // How long the running batch had nothing to do but wait.
  mutable idleSince: Clock.timeRef,
  mutable secondsWaited: float,
  mutable stuckTimer: Null.t<Clock.timer>,
  // Those that await answers.
  mutable awaiting: array<run>,
  // What everything asked for in vain in this turn of the event loop gets.
  mutable abort: Null.t<abort>,
}

@set external setLength: (array<'a>, int) => unit = "length"

let clock = (loop: t) => loop.runtime.hostState->HostState.clock

// Of handlers that read `context.isPreload`, runs early are for what they find out alone. The
// one that counts comes at the event's turn, one after another, and is never aborted.
let readsIsPreload = (loop: t) => loop.runtime.readsIsPreload

// What so many events in a row that miss nothing show: the handlers find all they ask for at
// hand, and need no preload run.
let eventsToSkipPreload = 64

let needsPreload = ({eventsSinceMiss}: t, {hadPreload}: event) =>
  !hadPreload && eventsSinceMiss < eventsToSkipPreload

let eventAt = (loop: t, position) => loop.events->Array.get((position -. loop.front)->Float.toInt)

// Those come first in a batch.
let isAfterRollback = ({events}: t) =>
  switch events->Array.get(0) {
  | Some({subject: Rollback(_)}) => true
  | Some({subject: Item(_)}) | None => false
  }

// The first event no run that counts is over for. More than one goes on for `onRollback` alone.
let ranUntil = ({nextFresh, front} as loop: t) => {
  let until = ref(loop->isAfterRollback ? front : Math.max(front, nextFresh -. 1.))
  while (
    until.contents < nextFresh &&
      switch loop->eventAt(until.contents)->Option.flatMap(({run}) => run->Null.toOption) {
      | Some({status: Running | Failed(_)}) => false
      | _ => true
      }
  ) {
    until := until.contents +. 1.
  }
  until.contents
}

// Handlers of `onRollback` are over before any other starts. They only read, so those of
// other chains don't wait for each other.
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
