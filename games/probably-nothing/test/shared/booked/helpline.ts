import type { Booked } from "../booked.ts";

export default {
  seconds: [
    { where: "letters", adds: -0.8, why: "One short line before the bars" },
    { where: "letters", adds: -0.6, why: "Less waiting on both sides of it", isWaiting: true },
    { where: "locks", adds: 1.5, why: "Somebody calls, and the Helpline answers" },
    { where: "locks", adds: -1.7, why: "The plug may be taken from the first word on, and the curtain closes over the last one", isWaiting: true },
  ],
  costs: [{ ride: "locks", triangles: 11_000, draws: 12, programs: 2 }],
  looks: [
    { ride: "letters", what: "Bars, a red light that walks away along a wire, and a card that swings, with no computer behind them", why: "The computer is first seen behind the steel door" },
    { ride: "head", what: "What stands on the steel door is larger", why: "It was a little too small to be read on a computer" },
    { ride: "locks", what: "A switchboard before the computer, a wire over the wagon that lights up, and warmer light once somebody has been put through", why: "The player helps the Helpline to help somebody" },
  ],
} satisfies Booked;
