// Which event runs next.
//
// Those run early may have to run again, so only so many do.

open HandlerRun
open RunState
open RunLog
open RunAsks

// Of a run nothing aborts, once every event before its own is over.
let tellOfFailure = (loop: t) =>
  switch loop->eventAt(loop->ranUntil)->Option.flatMap(({run}) => run->Null.toOption) {
  | Some({status: Failed(_), isInOrder: true, awaitsAnswers: true} as run) =>
    loop->leaveOrder(run)
    loop->push(Fails, 0.)
    loop.logOf = -1.
  | _ => ()
  }

let waitsForRowsAlone = (asked: array<asked>) => {
  let waiting = asked->Array.filter(({answered}) => answered === None)
  waiting->Utils.Array.notEmpty && waiting->Array.every(({askedFor}) => !(askedFor->isForOutput))
}

type nextRun = {position: float, isPreload: bool}

// Of handlers that read `context.isPreload`: the run that counts, once the one of the event
// before is over, or the next that finds out what an event needs.
let nextAfterPreloads = (loop: t) => {
  let {nextFresh, nextPreload, front, mayStartUntil, runtime: {hostState}} = loop
  let end = front +. loop.events->Array.length->Int.toFloat
  let fresh = loop->eventAt(nextFresh)
  // One of a later batch may yet have to run again.
  let isOfBatch = loop.batch->Option.mapOr(false, ({end}) => nextFresh < end)
  let mayCount =
    isOfBatch &&
    switch fresh {
    | Some({subject: Rollback(_)}) => !(loop->waitsForRollback(nextFresh))
    | Some({subject: Item(_)}) | None => loop->ranUntil === nextFresh
    }
  switch fresh {
  // Rust is yet to tell which events are stored.
  | _ if mayStartUntil < front => None
  | Some(event) if mayCount && event->needsPreload => Some({position: nextFresh, isPreload: true})
  | _ =>
    switch fresh->Option.flatMap(({run}) => run->Null.toOption) {
    // A handler that tells preload runs apart may count on one being over.
    | Some({status: Running, toldIsPreload: true}) => None
    // It would be dropped as another takes its place.
    | Some({status: Running, isPreload: true}) if !(hostState->HostState.abortsRuns) => None
    // The one that counts would wait for the same rows, though maybe not for the same effects.
    | Some({status: Running, asked, event: {isStuck: false}}) if asked->waitsForRowsAlone => None
    // Nor before the effects it called are.
    | Some({lookedUpIn}) if lookedUpIn >= loop.heardOf => None
    | _ if mayCount && nextFresh < end => Some({position: nextFresh, isPreload: false})
    | _ => None
    }->Option.orElse({
      let next = ref(Math.max(nextPreload, nextFresh))
      while (
        next.contents < end && !(loop->eventAt(next.contents)->Option.mapOr(false, needsPreload))
      ) {
        next := next.contents +. 1.
      }
      loop.nextPreload = next.contents
      next.contents < end &&
      next.contents <= mayStartUntil &&
      !(loop->waitsForRollback(next.contents))
        ? Some({position: next.contents, isPreload: true})
        : None
    })
  }
}

// Those run early may have to run again, so only so many do. None starts on rows that a run of an
// event before others had put back, or it would have to run again, and put back rows as well:
// Rust first names those others.
let nextInOrder = (loop: t) => {
  let {nextFresh, eventsPerProbe} = loop
  let end = loop.front +. loop.events->Array.length->Int.toFloat
  if nextFresh >= end {
    None
  } else if loop.stretch !== Null.null {
    Some(nextFresh)
  } else if loop.heardOf <= loop.rowsPutBackIn {
    None
  } else {
    let probe = Math.ceil(nextFresh /. eventsPerProbe) *. eventsPerProbe
    // The front waits for nobody.
    let next = probe < end && nextFresh > loop.front ? probe : nextFresh
    next <= loop.mayStartUntil && !(loop->waitsForRollback(next)) ? Some(next) : None
  }
}
