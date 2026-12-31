import { RIDES } from "../../../src/together/rides.ts";
import type { Booked } from "../booked.ts";

/** The whole evening is 0.9 s longer with it at a computer, and 1.2 s shorter on a phone. */
export default {
  seconds: [
    { where: "dao", adds: 2, why: "The jar is told of when it can be made out, and not while it is still a dot at the far end", isWaiting: true },
    { where: "kitties", adds: 2.4, why: "The first cat is told of when it is big enough to be seen on a phone", isWaiting: true },
    { where: "weekend, head, peg and locks", adds: -3.2, why: "The wagon rolls on where it used to stop hard and start again", isWaiting: true },
    { where: "all other rides", adds: -0.3, why: "The same", isWaiting: true },
  ],
  looks: [
    { ride: "weekend", hall: 5, what: "The scene is seen from nearer by", why: "It was told of when it filled hardly any of the picture" },
    ...RIDES.map((ride) => ({ ride, what: "On an upright phone the wagon takes a tenth less of the picture at most stops and a third less at some, and the hall as much more", why: "Nearly half of the picture was wagon, where there was nothing to do in it" })),
  ],
} satisfies Booked;
