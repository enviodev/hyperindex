// Time for a scenario that only moves when the test moves it. The clock itself
// is the Rust one (`clock.rs`): the queue, the time, the seeded generator and
// the timeline live there, shared with any Rust code under test. What stays
// here is what only JS can hold — the callbacks of the timers ReScript arms,
// keyed by the id the clock hands back — and the advance loop, which has to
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
  @get external parked: t => int = "parked"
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
  // Waiting for Rust work to be handed back with nothing left to run.
  rustIdleListeners: array<unit => unit>,
  // Whether each piece of Rust work the run started is idle.
  rustIdleChecks: array<unit => bool>,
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
  native: Core.getAddon().virtualClock->Native.make(seedFromEnv()),
  callbacks: Map.make(),
  turns: Map.make(),
  nextTurn: 0,
  events: 0,
  rustIdleListeners: [],
  rustIdleChecks: [],
}

// Rust work moves again only when the test does something: every driver the
// run started is idle.
let isRustSettled = (clock: t) => clock.rustIdleChecks->Array.every(isIdle => isIdle())

// Resolves when Rust work is next handed back with nothing left to run, before
// the code that takes it continues.
let nextRustIdle = (clock: t) =>
  Promise.make((resolve, _) => clock.rustIdleListeners->Array.push(resolve)->ignore)

let toClock = (clock: t): Clock.t => {
  now: () => clock.native->Native.now,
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
  virtualHandle: clock.native->(Utils.magic: Native.t => Clock.virtualHandle),
  watchRustIdle: isIdle => clock.rustIdleChecks->Array.push(isIdle)->ignore,
  rustIdle: () => {
    let listeners = clock.rustIdleListeners->Array.copy
    clock.rustIdleListeners->Utils.Array.clearInPlace
    listeners->Array.forEach(listener => listener())
  },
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
