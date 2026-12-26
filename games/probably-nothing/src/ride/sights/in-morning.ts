import type { SightList } from "./list.ts";
import { firstFlame, FlameInTheWall, soupAtLast } from "./passed-on.ts";

export const morning: SightList = {
  sights: [
    { hall: 2, side: 1, x: 1.88, seenFrom: 5.6, load: firstFlame },
    // The wall that the first one gives it into.
    { hall: 3, side: 1, load: FlameInTheWall.load, halls: 6 },
    { hall: 9, side: -1, load: soupAtLast },
  ],
};
