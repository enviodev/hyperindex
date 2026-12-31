import type { Booked } from "../booked.ts";

const [LESS_WAGON, WHY] = ["On an upright phone the wagon takes a third less of the picture, and the hall as much more", "Nearly half of the picture was wagon, where there was nothing to do in it"];

/** Its seconds are in the ledger. These stops are all that nobody has approved yet. */
export default {
  looks: [
    { ride: "weekend", hall: 5, what: "The scene is seen from nearer by", why: "It was told of when it filled hardly any of the picture" },
    ...([["defi", 2], ["defi", 3], ["merge", 3], ["letters", 3], ["head", 6], ["locks", 1], ["morning", 3], ["morning", 6]] as const).map(([ride, hall]) => ({ ride, hall, what: LESS_WAGON, why: WHY })),
  ],
} satisfies Booked;
