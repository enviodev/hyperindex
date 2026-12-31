import type { Booked } from "../booked.ts";

/** The whole evening is 1.0 s longer with it at a computer, and 1.1 s shorter on a phone. */
export default {
  seconds: [
    { where: "dao", adds: 1.7, why: "The hands are told of when they can be seen, and not while they are still a dot at the far end", isWaiting: true },
    { where: "kitties", adds: 2.4, why: "The first cat is told of when it is big enough to be seen on a phone", isWaiting: true },
    { where: "weekend, head, peg and locks", adds: -2.8, why: "The wagon rolls on where it used to stop hard and start again", isWaiting: true },
    { where: "all other rides", adds: -0.3, why: "The same", isWaiting: true },
  ],
  looks: [
    { ride: "weekend", hall: 5, what: "The scene is seen from nearer by", why: "It was told of when it filled hardly any of the picture" },
  ],
} satisfies Booked;
