open Vitest

describe("Clock", () => {
  it("Spreads a delay across the half-window below it", t => {
    // Every indexer on one provider loses its stream in the same instant when
    // that provider blinks; putting them all back on one schedule is what turns
    // a blip into a stampede.
    let samples = Belt.Array.makeBy(200, _ => Clock.real->Clock.jitter(1_000))
    let first = samples->Array.getUnsafe(0)

    t.expect((
      samples->Array.every(v => v >= 500 && v < 1_000),
      samples->Array.some(v => v !== first),
      // A delay of nothing has nothing to spread.
      Clock.real->Clock.jitter(0),
    )).toStrictEqual((true, true, 0))
  })

  it("Refuses a random draw from the real clock on virtual time", t => {
    // A draw that reaches past the test's clock is unseeded, so the run no
    // longer replays from its seed.
    Clock.refuseReal := true
    let refusal = try {
      Clock.real.random()->ignore
      None
    } catch {
    | JsExn(error) => error->JsExn.message
    }
    Clock.refuseReal := false

    t.expect(refusal).toStrictEqual(
      Some(
        "Clock.real drew a random number on virtual time. Use the clock the code was given, so the run replays from ENVIO_TEST_SEED.",
      ),
    )
  })
})
