import type { SightList } from "./list.ts";
import { firstFlame, FlameAlongTheRow, soupAtLast } from "./passed-on.ts";

export const morning: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.98, seenFrom: 6.8, load: firstFlame },
    // The row that the first two pass it on to.
    { hall: 2, side: 1, seenFrom: 7.6, load: FlameAlongTheRow.load, halls: 2 },
    { hall: 4, side: -1, load: soupAtLast },
  ],
};
