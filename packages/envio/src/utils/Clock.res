// What the source layer reads time from and arms its timers on. A test can hand
// it a clock that only moves when the test moves it, which takes the scheduler
// out of every race between a timer and the step a test is taking. The label
// names a timer in that clock's timeline; the real clock ignores it.
//
// Time itself is Rust's (`cli/src/clock.rs`): every clock here is a Rust one,
// which Rust code is handed to sleep on, so both sides read one timeline. The
// real one is read in JavaScript, on Rust's timeline, without the napi hop.
type timer

// The addon's `Clock`.
type native

module Native = {
  @send external real: Core.clockCtor => native = "real"
  @send external now: native => float = "now"
  @send external random: native => float = "random"
}

type t = {
  now: unit => float,
  setTimeout: (~label: string, unit => unit, int) => timer,
  clearTimeout: timer => unit,
  random: unit => float,
  // A function, so a module that defaults to the real clock doesn't load the
  // addon on import.
  native: unit => native,
}

// Test-only. Set while a test drives a run on virtual time, so code that reaches
// past the clock it was given fails where it does, instead of arming a timer
// the test can neither see nor move.
let refuseReal = ref(false)

let refused = what =>
  JsError.throwWithMessage(
    `Clock.real ${what} on virtual time. Use the clock the code was given, so advanceTime can see and move it.`,
  )

let realNative = ref(None)
let getRealNative = () =>
  switch realNative.contents {
  | Some(native) => native
  | None =>
    let native = Core.getAddon().clock->Native.real
    realNative := Some(native)
    native
  }

// How far Rust's real timeline is ahead of `performance.now()`. Both read one
// monotonic counter (`Instant` and libuv's `uv_hrtime`: CLOCK_MONOTONIC on
// Linux, the mach absolute time on macOS) from different origins, so the gap is
// a constant, measured once instead of crossing napi on every reading. Each
// sample brackets a Rust reading between two JavaScript ones, which bounds the
// gap from both sides. Any gap between the bounds keeps every sample in order;
// the midpoint leaves the most room for the readings after it.
let calibrationSamples = 1_000
let rustAheadMillis = ref(None)
let getRustAheadMillis = () =>
  switch rustAheadMillis.contents {
  | Some(millis) => millis
  | None =>
    let native = getRealNative()
    let atLeast = ref(-.Float.Constants.maxValue)
    let atMost = ref(Float.Constants.maxValue)
    for _ in 1 to calibrationSamples {
      let before = Performance.now()
      let rust = native->Native.now
      let after = Performance.now()
      atLeast := Math.max(atLeast.contents, rust -. after)
      atMost := Math.min(atMost.contents, rust -. before)
    }
    let millis = (atLeast.contents +. atMost.contents) /. 2.
    rustAheadMillis := Some(millis)
    millis
  }

// Monotonic: every reading is only ever compared with another, and a wall
// clock corrected mid-run would make a connection look like it served for
// minutes, or a benched source look recovered. Its timers stay on the event
// loop: the callbacks are JavaScript's, and arming them through Rust would only
// add a hop.
let real: t = {
  now: () =>
    refuseReal.contents ? refused("read the time") : Performance.now() +. getRustAheadMillis(),
  // A zero delay is a turn of the event loop on either clock.
  setTimeout: (~label, callback, millis) =>
    refuseReal.contents && millis > 0
      ? refused(`armed "${label}"`)
      : setTimeout(callback, millis)->(Utils.magic: timeoutId => timer),
  clearTimeout: timer => clearTimeout(timer->(Utils.magic: timer => timeoutId)),
  random: () => getRealNative()->Native.random,
  native: getRealNative,
}

// A reading of one clock, for measuring a duration on it. Opaque, so it can't be
// mixed up with other milliseconds or read against another clock's numbers.
type timeRef

let readTimeRef = (clock: t) => clock.now()->(Utils.magic: float => timeRef)

let secondsBetween = (~from: timeRef, ~to: timeRef) =>
  (to->(Utils.magic: timeRef => float) -. from->(Utils.magic: timeRef => float)) /. 1000.

let secondsSince = (clock: t, since) => secondsBetween(~from=since, ~to=clock->readTimeRef)

let delay = (clock: t, ~label, millis) =>
  Promise.make((resolve, _reject) => clock.setTimeout(~label, () => resolve(), millis)->ignore)

// Half the delay fixed, half spread across it. Every indexer pointed at one
// provider loses its stream, or gives up on a quiet chain, in the same instant
// that provider blinks, and putting them all back on the same schedule is how a
// blip becomes a stampede.
let jitter = (clock: t, delay) =>
  delay / 2 + (clock.random() *. (delay / 2)->Int.toFloat)->Float.toInt
