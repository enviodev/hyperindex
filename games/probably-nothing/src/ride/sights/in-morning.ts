import type { SightList } from "./list.ts";
import { firstFlame, FlameAlongTheRow, soupAtLast } from "./passed-on.ts";

export const morning: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.98, seenFrom: 6.2, load: firstFlame },
    // The row that the first two pass it on to.
    { hall: 2, side: 1, seenFrom: 6.4, load: FlameAlongTheRow.load, halls: 6 },
    { hall: 8, side: -1, load: soupAtLast },
  ],
};
