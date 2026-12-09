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
})
