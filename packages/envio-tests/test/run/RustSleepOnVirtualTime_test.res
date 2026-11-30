open Vitest

@val external setImmediate: (unit => unit) => unit = "setImmediate"

@send external sleepInRust: (VirtualClock.Native.t, string, int) => promise<float> = "sleepInRust"
@get external parkedSleeps: VirtualClock.Native.t => int = "parkedSleeps"

// Rust work runs on the addon's threads, so a test can't step past it by
// counting turns of the event loop. It is settled once every Rust call the test
// still awaits is parked on the virtual clock, where only advancing time moves
// it.
let makeRustCalls = (clock: VirtualClock.t) => {
  let awaited = ref(0)
  let woken = []
  let sleep = (label, millis) => {
    awaited := awaited.contents + 1
    clock.native
    ->sleepInRust(label, millis)
    ->Promise.thenResolve(now => {
      awaited := awaited.contents - 1
      woken->Array.push((label, now))
    })
    ->ignore
  }
  let settle = async () => {
    let turns = ref(0)
    while awaited.contents !== clock.native->parkedSleeps {
      if turns.contents > 100_000 {
        JsError.throwWithMessage("Rust calls never settled")
      }
      turns := turns.contents + 1
      // Real time: the addon's threads answer off the clock.
      await Promise.make((resolve, _) => setImmediate(() => resolve()))
    }
  }
  (sleep, settle, woken)
}

describe("Rust code sleeping on virtual time", () => {
  Async.it(
    "Wakes each Rust sleep at its exact time, seen by the test before advanceTime returns",
    async t => {
      let rounds = Array.make(~length=200, ())->Array.mapWithIndex((_, round) => round)
      let observed = []
      for round in 0 to rounds->Array.length - 1 {
        let clock = VirtualClock.make()
        let (sleep, settle, woken) = makeRustCalls(clock)
        sleep("first", 100)
        sleep("second", 250)
        await clock->VirtualClock.advance(100, ~settle)
        let afterFirst = woken->Array.copy
        await clock->VirtualClock.advance(149, ~settle)
        let beforeSecond = woken->Array.copy
        await clock->VirtualClock.advance(1, ~settle)
        observed->Array.push((round, afterFirst, beforeSecond, woken->Array.copy))
      }
      t.expect(observed).toEqual(
        rounds->Array.map(
          round => (
            round,
            [("first", 100.)],
            [("first", 100.)],
            [("first", 100.), ("second", 250.)],
          ),
        ),
      )
    },
  )
})
