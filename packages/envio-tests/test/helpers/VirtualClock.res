// Time for a scenario that only moves when the test moves it. The clock itself
// is the Rust one (`clock.rs`): the queue, the time, the seeded generator and
// the timeline live there, shared with any Rust code under test. What stays
// here is what only JS can hold (the callbacks of the timers ReScript arms,
// keyed by the id the clock hands back) and the advance loop, which has to
// let the indexer settle between timers.
module Native = {
  type t
  type fired = {id: int}

  @send external make: (Core.virtualClockCtor, int) => t = "new"
  @send external now: t => float = "now"
  @send external random: t => float = "random"
  @send external arm: (t, string, float) => int = "arm"
  @send external clear: (t, int) => unit = "clear"
  @send external beginAdvance: (t, float) => float = "beginAdvance"
  @send external fireNext: (t, float) => Nullable.t<fired> = "fireNext"
  @send external endAdvance: (t, float) => unit = "endAdvance"
  @send external note: (t, string) => unit = "note"
  @send external describe: t => string = "describe"
  @send external activity: t => int = "activity"
  @send external busy: t => int = "busy"
  @send external networkCalls: t => int = "networkCalls"
  @send external hold: t => unit = "hold"
  @send external release: t => unit = "release"
  @send external asClock: t => Clock.native = "asClock"
}

type t = {
  native: Native.t,
  callbacks: Map.t<int, unit => unit>,
  // Zero-delay timers, keyed by the negative ids handed out for them.
  turns: Map.t<int, timeoutId>,
  mutable nextTurn: int,
  // Every timer armed, cleared or run and every note, so a caller can tell a
  // run that is still doing things from one that has gone quiet.
  mutable events: int,
  mutable isHeldThisTurn: bool,
}

let seedFromEnv = () =>
  switch NodeJs.Process.process.env->Dict.get("ENVIO_TEST_SEED") {
  | None | Some("") => (Math.random() *. 2147483647.)->Float.toInt
  | Some(seed) =>
    switch seed->Int.fromString {
    | Some(seed) if seed >= 0 => seed
    | _ =>
      JsError.throwWithMessage(`ENVIO_TEST_SEED must be a non-negative integer, got "${seed}".`)
    }
  }

let make = () => {
  native: Core.getAddon().testing.virtualClock->Native.make(seedFromEnv()),
  callbacks: Map.make(),
  turns: Map.make(),
  nextTurn: 0,
  events: 0,
  isHeldThisTurn: false,
}

let toClock = (clock: t): Clock.t => {
  native: () => clock.native->Native.asClock,
  now: () => clock.native->Native.now,
  wallTime: () => clock.native->Native.now,
  setTimeout: (~label, callback, millis) => {
    clock.events = clock.events + 1
    if millis <= 0 {
      // No time passes, only a turn of the event loop, so there is nothing for
      // a test to advance: waiting on it would be noise in every retry.
      clock.nextTurn = clock.nextTurn - 1
      let id = clock.nextTurn
      clock.turns->Map.set(id, setTimeout(() => {
          clock.turns->Map.delete(id)->ignore
          clock.events = clock.events + 1
          clock.native->Native.note(`ran ${label} with no delay`)
          callback()
        }, 0))
      id->(Utils.magic: int => Clock.timer)
    } else {
      let id = clock.native->Native.arm(label, millis->Int.toFloat)
      clock.callbacks->Map.set(id, callback)
      id->(Utils.magic: int => Clock.timer)
    }
  },
  clearTimeout: timer => {
    clock.events = clock.events + 1
    let id = timer->(Utils.magic: Clock.timer => int)
    switch clock.turns->Map.get(id) {
    | Some(turn) =>
      clearTimeout(turn)
      clock.turns->Map.delete(id)->ignore
    // A turn that already ran; its negative id was never the clock's.
    | None if id < 0 => ()
    | None =>
      clock.callbacks->Map.delete(id)->ignore
      clock.native->Native.clear(id)
    }
  },
  random: () => clock.native->Native.random,
}

// Grows with everything either side does on this clock, so a caller can tell
// a run still doing things from one gone quiet.
let activity = (clock: t) => clock.events + clock.native->Native.activity

// Rust work on this clock is runnable, or a call it made to JavaScript hasn't
// run yet. Nothing has settled while it is.
let busyCount = (clock: t) => clock.native->Native.busy
let isBusy = (clock: t) => clock->busyCount > 0
// Source requests out on the network, which no busy count can show.
let networkCalls = (clock: t) => clock.native->Native.networkCalls

// Keeps the engine from moving until this turn of the event loop ends, so what
// a test does in one turn, like answering several queries, reaches it together.
let holdThisTurn = (clock: t) =>
  if !clock.isHeldThisTurn {
    clock.isHeldThisTurn = true
    clock.native->Native.hold
    NodeJs.setImmediate(() => {
      clock.isHeldThisTurn = false
      clock.native->Native.release
    })
  }

// Puts something the test did on the timeline, between the timers around it.
let note = (clock: t, event) => {
  clock.events = clock.events + 1
  clock.native->Native.note(event)
}

// Fires every timer due in the next `millis`, in order, letting the indexer
// settle after each so a timer one of them arms lands in the same pass.
let advance = async (clock: t, millis, ~settle: unit => promise<unit>) => {
  if millis < 0 {
    JsError.throwWithMessage(`advanceTime takes a duration, got ${millis->Int.toString}ms.`)
  }
  let until = clock.native->Native.beginAdvance(millis->Int.toFloat)
  await settle()
  let continue = ref(true)
  while continue.contents {
    switch clock.native->Native.fireNext(until)->Nullable.toOption {
    | Some({id}) =>
      switch clock.callbacks->Map.get(id) {
      | Some(callback) =>
        clock.callbacks->Map.delete(id)->ignore
        callback()
      | None => ()
      }
      await settle()
    | None => continue := false
    }
  }
  clock.native->Native.endAdvance(until)
}

let describe = (clock: t) => clock.native->Native.describe
