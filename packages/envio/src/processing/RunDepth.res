// How far runs of one handler ahead of the front have to go to learn all they
// can.
//
// A handler asks for things in goes: all it asks for before it waits for an
// answer. Past the last go in which something wasn't at hand, a run learns nothing
// the front would have to wait for. So later runs stop at that go: what it asks
// for is loaded, and the run is over, having cost little more than its start.

// Set when some handler's runs have to go further than those there were.
type risen = {mutable isRisen: bool}

type t = {
  stat: option<HostState.handlerStat>,
  risen: risen,
  // The deepest go in which something wasn't at hand, over the period that ended
  // last and since.
  mutable deepest: int,
  mutable deepestLately: int,
  // Runs that were over in this period, having gone to their end.
  mutable runsToEnd: int,
  mutable isKnown: bool,
  mutable started: int,
  // It reads context.isPreload, and may count on a run in which that is true to
  // get to its end.
  mutable readsIsPreload: bool,
  // One of its runs waited for what another asked `context` for, through a promise kept
  // outside: a run that ends early would leave that one waiting for good.
  mutable sharesPromises: bool,
}

// Runs to the end that tell how far the ones after them have to go.
let runsToKnow = 32
// Those that tell they needn't go as far any more: what few events ask for may be
// at hand for all of a short period.
let runsToForget = 256
// One in so many goes to its end still, to notice when that changes.
let goesToEndEvery = 128

let toEnd = 0x3fffffff

let make = (~stat, ~risen): t => {
  stat,
  risen,
  deepest: 0,
  deepestLately: 0,
  runsToEnd: 0,
  isKnown: false,
  started: 0,
  readsIsPreload: false,
  sharesPromises: false,
}

// The go the next run ahead of an event stops at, given that the one before got to
// `ranTo`. 0 when it needn't start.
let nextStop = (depth: t, ~ranTo) => {
  let stop =
    !depth.isKnown || ((depth.readsIsPreload || depth.sharesPromises) && depth.deepest > 0)
      ? toEnd
      : depth.deepest
  if ranTo >= stop {
    0
  } else if depth.isKnown {
    depth.started = depth.started + 1
    mod(depth.started, goesToEndEvery) === 0 ? toEnd : stop
  } else {
    stop
  }
}

// Whether something a run of the handler asks for may not be at hand.
let mayMiss = (depth: t) => !depth.isKnown || depth.deepest > 0

// What a run asked for in its `go`-th go isn't at hand.
let noteMiss = (depth: t, ~go) => {
  if go > depth.deepestLately {
    depth.deepestLately = go
  }
  if go > depth.deepest {
    depth.deepest = go
    depth.risen.isRisen = depth.isKnown
  }
}

// The run to the end is over. Its deepest miss may be of the period before.
let noteEnd = (depth: t, ~deepestMiss) => {
  if deepestMiss > depth.deepestLately {
    depth.deepestLately = deepestMiss
  }
  depth.runsToEnd = depth.runsToEnd + 1
  if depth.runsToEnd >= (depth.isKnown ? runsToForget : runsToKnow) {
    depth.isKnown = true
    depth.deepest = depth.deepestLately
    depth.deepestLately = 0
    depth.runsToEnd = 0
  }
}
