// What a batch knows of a handler from the batches before it: how to run its
// events.
//
// In order, an event runs once, on what the events before it left. That is
// all a handler needs whose rows are at hand. One that waits, for storage, an
// effect or a request of its own, would have every event wait in turn: its
// events are started ahead of their order instead, waiting together, and
// those that read what an earlier event then wrote run again.

type t = {
  stat: option<HostState.handlerStat>,
  // The batch the rest is for.
  mutable batch: int,
  mutable runsAhead: bool,
  // Seconds its runs in order took, and how much of it they waited.
  mutable inOrderSeconds: float,
  mutable stalledSeconds: float,
  // Its runs started ahead that called an effect or filtered with getWhere,
  // which always wait.
  mutable waits: int,
  // Started ahead until this batch, after `backoff` batches: it mostly
  // waited when last run in order.
  mutable aheadUntil: int,
  mutable backoff: int,
  // It read context.isPreload, so no preload run of it can be kept: it only
  // makes its rows and effects ready, which is of use ahead and never in
  // order.
  mutable readsIsPreload: bool,
}

// So few waits in a batch cost less than running its events twice.
let maxWaits = 4
// Tried in order again after one batch: its rows may come with it by then, and
// a handler that reads context.isPreload runs twice for as long as it's ahead.
let minBackoff = 1
let maxBackoff = 64

// The first batch starts it ahead by default: nothing is known of what it waits
// for.
let make = (~stat, ~runsAhead=true): t => {
  stat,
  batch: 0,
  runsAhead,
  inOrderSeconds: 0.,
  stalledSeconds: 0.,
  waits: 0,
  aheadUntil: 0,
  backoff: 0,
  readsIsPreload: false,
}

let startBatch = (profile: t, ~batch) =>
  if profile.batch !== batch {
    if profile.inOrderSeconds > 0. && !profile.runsAhead {
      // Started ahead, an event mostly runs at most once more and waits with the
      // others: worth it once waiting in turn takes longer than running.
      if profile.stalledSeconds *. 2. > profile.inOrderSeconds {
        profile.backoff = Math.Int.min(maxBackoff, Math.Int.max(minBackoff, profile.backoff * 2))
        profile.aheadUntil = batch + profile.backoff
      } else {
        profile.backoff = 0
      }
    }
    profile.runsAhead =
      profile.batch === 0 || profile.waits >= maxWaits || batch < profile.aheadUntil
    profile.batch = batch
    profile.inOrderSeconds = 0.
    profile.stalledSeconds = 0.
    profile.waits = 0
  }

let noteWait = (profile: t) => profile.waits = profile.waits + 1
