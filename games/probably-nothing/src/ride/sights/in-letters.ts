import { aSweetPerName, glassLetterboxes, theyLookAtUs } from "./letters-glass.ts";
import type { SightList } from "./list.ts";

export const letters: SightList = {
  wears: ["nosyNeighbour"],
  sights: [
    { hall: 3, side: -1, load: glassLetterboxes },
    { hall: 19, side: 1, load: aSweetPerName },
    { hall: 36, side: -1, load: theyLookAtUs },
  ],
};
