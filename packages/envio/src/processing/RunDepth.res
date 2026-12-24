// How far runs of one handler ahead of the front have to go to learn all they
// can.
//
// A handler asks for things in goes: all it asks for before it waits for an
// answer. Past the last go in which something wasn't at hand, a run learns nothing
// the front would have to wait for. So later runs stop at that go: what it asks
// for is loaded, and the run is over, having cost little more than its start.

type t = {
  stat: option<HostState.handlerStat>,
  // The deepest go in which something wasn't at hand, over the runs to the end
  // of this period and the one before.
  mutable deepest: int,
  mutable deepestLately: int,
  // Runs to the end in this period.
  mutable runsToEnd: int,
  mutable isKnown: bool,
  mutable started: int,
  // It reads context.isPreload, and may count on a run in which that is true to
  // get to its end. Or it waits for things of its own, which a run ahead does
  // side by side with others.
  mutable neverStops: bool,
}

// Runs to the end that tell how far the ones after them have to go.
let period = 32
// One in so many goes to its end still, to notice when that changes.
let goesToEndEvery = 16

let toEnd = 0x3fffffff

let make = (~stat): t => {
  stat,
  deepest: 0,
  deepestLately: 0,
  runsToEnd: 0,
  isKnown: false,
  started: 0,
  neverStops: false,
}

// The go the handler's next run ahead stops at, 0 when it needn't start.
let nextStop = (depth: t) =>
  if !depth.isKnown || depth.neverStops {
    toEnd
  } else {
    depth.started = depth.started + 1
    mod(depth.started, goesToEndEvery) === 0 ? toEnd : depth.deepest
  }

// What the run asked for in its `go`-th go isn't at hand.
let noteMiss = (depth: t, ~go) =>
  if go > depth.deepestLately {
    depth.deepestLately = go
    if go > depth.deepest {
      depth.deepest = go
    }
  }

let noteEnd = (depth: t) => {
  depth.runsToEnd = depth.runsToEnd + 1
  if depth.runsToEnd >= period {
    depth.isKnown = true
    depth.deepest = depth.deepestLately
    depth.deepestLately = 0
    depth.runsToEnd = 0
  }
}
