import { aSweetPerName, glassLetterboxes, theyLookAtUs } from "./letters-glass.ts";
import type { SightList } from "./list.ts";

export const letters: SightList = {
  wears: ["nosyNeighbour"],
  sights: [
    { hall: 2, side: -1, load: glassLetterboxes },
    { hall: 9, side: 1, load: aSweetPerName },
    { hall: 13, side: -1, load: theyLookAtUs },
  ],
};
