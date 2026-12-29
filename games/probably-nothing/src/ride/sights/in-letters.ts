import { drawsTheCurtain } from "./bath.ts";
import { aSweetPerName, glassLetterboxes, theyLookAtUs } from "./letters-glass.ts";
import type { SightList } from "./list.ts";

export const letters: SightList = {
  sights: [
    { hall: 1, side: -1, seenFrom: 5.4, load: glassLetterboxes },
    { hall: 2, side: 1, x: 1.95, seenFrom: 6.2, load: drawsTheCurtain },
    { hall: 6, side: 1, load: aSweetPerName },
    { hall: 7, side: -1, load: theyLookAtUs },
  ],
};
