import type { Booked } from "../booked.ts";

export default {
  seconds: [
    { where: "kitties", adds: -3, why: "Nobody stops at the queue any more, and nobody says a word there." },
    { where: "merge", adds: -2, why: "The date is said once." },
    { where: "genesis, dao, peg, weekend, letters", adds: -2.6, why: "Shorter lines, and each year is said once." },
    { where: "halt", adds: 0.8, why: "First, a look back." },
    { where: "morning ride", adds: 1.9, why: "It says that we rode past 2019." },
    { where: "room", adds: -2.9, why: "The last call of the Helpline asks what Ines needed." },
    { where: "room", adds: 1.8, why: "GM-9 owns up to the one thing that was pretended." },
    { where: "room", adds: -2.9, why: "Shorter words before the vote, on two calls and in the dark room." },
  ],
} satisfies Booked;
