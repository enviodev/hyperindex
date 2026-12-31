import { drawsTheCurtain } from "./bath.ts";
import { aSweetPerName, glassLetterboxes, theyLookAtUs } from "./letters-glass.ts";
import type { SightList } from "./list.ts";

export const letters: SightList = {
  sights: [
    { hall: 1, side: -1, x: 1.86, turn: 0.15, seenFrom: 6.27, builtIn: { from: 5.65, to: 7.35, up: 2.5, deep: 0.2 }, load: glassLetterboxes },
    { hall: 2, side: 1, x: 1.95, seenFrom: 6.2, load: drawsTheCurtain },
    { hall: 6, side: 1, x: 1.86, turn: 0.1, builtIn: { from: 5.5, to: 7.05, up: 3.05, deep: 0.2 }, load: aSweetPerName },
    { hall: 7, side: -1, x: 1.82, load: theyLookAtUs },
  ],
};
