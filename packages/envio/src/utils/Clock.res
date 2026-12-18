// What the source layer reads time from and arms its timers on. A test can hand
// it a clock that only moves when the test moves it, which takes the scheduler
// out of every race between a timer and the step a test is taking. The label
// names a timer in that clock's timeline; the real clock ignores it.
//
// Every clock here carries a Rust one (`cli/src/clock.rs`), which Rust code is
// handed to sleep on. A virtual clock is one timeline and one seeded generator
// for both sides; the real one is read on each side, since no reading or draw
// crosses napi.
type timer

// The addon's `Clock`.
type native

module Native = {
  @send external real: Core.clockCtor => native = "real"
}

type t = {
  now: unit => float,
  // Unix milliseconds, for a time stored where a person reads it. `now` is
  // monotonic and has no epoch; a virtual clock has one timeline for both.
  wallTime: unit => float,
  setTimeout: (~label: string, unit => unit, int) => timer,
  clearTimeout: timer => unit,
  random: unit => float,
  // A function, so a module that defaults to the real clock doesn't load the
  // addon on import.
  native: unit => native,
}

// Test-only. Set while a test drives a run on virtual time, so code that reaches
// past the clock it was given fails where it does, instead of arming a timer
// the test can neither see nor move, or drawing a number its seed can't replay.
let refuseReal = ref(false)

let refused = (what, ~so="advanceTime can see and move it") =>
  JsError.throwWithMessage(
    `Clock.real ${what} on virtual time. Use the clock the code was given, so ${so}.`,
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

// Monotonic: every reading is only ever compared with another, and a wall
// clock corrected mid-run would make a connection look like it served for
// minutes, or a benched source look recovered. Read and timed on the event
// loop: the processing loop reads it around every handler, and the callbacks
// are JavaScript's, so going through Rust would only add a hop.
let real: t = {
  now: () => refuseReal.contents ? refused("read the time") : Performance.now(),
  wallTime: () => refuseReal.contents ? refused("read the wall time") : Date.now(),
  // A zero delay is a turn of the event loop on either clock.
  setTimeout: (~label, callback, millis) =>
    refuseReal.contents && millis > 0
      ? refused(`armed "${label}"`)
      : setTimeout(callback, millis)->(Utils.magic: timeoutId => timer),
  clearTimeout: timer => clearTimeout(timer->(Utils.magic: timer => timeoutId)),
  random: () =>
    refuseReal.contents
      ? refused("drew a random number", ~so="the run replays from ENVIO_TEST_SEED")
      : Math.random(),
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
