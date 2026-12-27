import type { SightList } from "./list.ts";
import { firstFlame, FlameAlongTheRow, soupAtLast } from "./passed-on.ts";

export const morning: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.98, seenFrom: 5.6, load: firstFlame },
    // The wall that the first one gives it into.
    { hall: 2, side: 1, load: FlameAlongTheRow.load, halls: 6 },
    { hall: 8, side: -1, load: soupAtLast },
  ],
};
