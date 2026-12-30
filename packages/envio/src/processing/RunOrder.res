// Tells which event runs next.

open HandlerRun
open RunState
open RunAsks

let waitsForRowsAlone = (asked: array<asked>) => {
  let waiting = asked->Array.filter(({answered}) => answered === None)
  waiting->Utils.Array.notEmpty && waiting->Array.every(({askedFor}) => !(askedFor->isForOutput))
}

type nextRun = {position: float, isPreload: bool}

// For handlers that read `context.isPreload`. The next run is the one that counts of the next
// event, if the one of the event before is over. Otherwise it is one that finds out what a later
// event needs.
let nextRunWithPreloads = (loop: t) => {
  let {nextEventInOrder, nextEventToPreload, front, mayStartUntil, runtime: {hostState}} = loop
  let end = front +. loop.events->Array.length->Int.toFloat
  let fresh = loop->eventAt(nextEventInOrder)
  // An event of a later batch may still have to start over, so its run that counts has to wait.
  let isOfBatch = loop.batch->Option.mapOr(false, ({end}) => nextEventInOrder < end)
  let mayCount =
    isOfBatch &&
    switch fresh {
    | Some({subject: Rollback(_)}) => !(loop->waitsForRollback(nextEventInOrder))
    | Some({subject: Item(_)}) | None => loop->ranUntil === nextEventInOrder
    }
  switch fresh {
  // Everything started over, and Rust hasn't said yet which events are stored.
  | _ if mayStartUntil < front => None
  | Some(event) if mayCount && event->needsPreload =>
    Some({position: nextEventInOrder, isPreload: true})
  | _ =>
    switch fresh->Option.flatMap(({run}) => run->Null.toOption) {
    // The handler read `context.isPreload`, so it may count on this run being over first.
    | Some({status: Running, toldIsPreload: true}) => None
    // The test indexer aborts no run, and the one that counts would take the place of this one.
    | Some({status: Running, kind: Preload}) if !(hostState->HostState.abortsRuns) => None
    // The run that counts would only wait for the same rows. It may do without the same effects.
    | Some({status: Running, asked, event: {isStuck: false}}) if asked->waitsForRowsAlone => None
    // Rust hasn't heard yet of what this run asked for.
    | Some({lastHandOverThatLooksUp}) if lastHandOverThatLooksUp >= loop.handOversRustHadTaken =>
      None
    | _ if mayCount && nextEventInOrder < end =>
      Some({position: nextEventInOrder, isPreload: false})
    | _ => None
    }->Option.orElse({
      let next = ref(Math.max(nextEventToPreload, nextEventInOrder))
      while (
        next.contents < end && !(loop->eventAt(next.contents)->Option.mapOr(false, needsPreload))
      ) {
        next := next.contents +. 1.
      }
      loop.nextEventToPreload = next.contents
      next.contents < end &&
      next.contents <= mayStartUntil &&
      !(loop->waitsForRollback(next.contents))
        ? Some({position: next.contents, isPreload: true})
        : None
    })
  }
}

type nextWithoutPreload = {
  position: float,
  // Those passed over are left for their turn, and not only for a probe.
  leavesOthers: bool,
}

// The next event, if JavaScript may start it without being told. Out of a stretch that is one that
// never ran and wasn't passed over, because Rust names all others. Only a limited number of them run
// early, since each may have to run again. None does after a run has replaced a row by an older
// version, until Rust named the events that have to run on the new ones first.
let nextEventToStart = (loop: t) => {
  let {nextEventInOrder, firstNeverStarted, eventsPerProbe} = loop
  let end = loop.front +. loop.events->Array.length->Int.toFloat
  if loop.stretch !== Null.null {
    nextEventInOrder < end ? Some({position: nextEventInOrder, leavesOthers: false}) : None
  } else if (
    firstNeverStarted >= end ||
      loop.handOversRustHadTaken <= loop.lastHandOverThatHoldsBackNewEvents
  ) {
    None
  } else {
    let probe = Math.ceil(firstNeverStarted /. eventsPerProbe) *. eventsPerProbe
    // The event at the front never waits for another, nor is it left for its turn, which came.
    let first = probe < end && firstNeverStarted > loop.front ? probe : firstNeverStarted
    let next = ref(first)
    if first > loop.front {
      while (
        next.contents <= loop.mayStartUntil &&
          loop->eventAt(next.contents)->Option.mapOr(false, isLeftForItsTurn)
      ) {
        next := next.contents +. eventsPerProbe
      }
    }
    let next = next.contents
    next < end && next <= loop.mayStartUntil && !(loop->waitsForRollback(next))
      ? Some({position: next, leavesOthers: next > first})
      : None
  }
}
