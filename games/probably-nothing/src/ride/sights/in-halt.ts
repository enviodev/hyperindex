import { duckForATicket, suitcaseInTheSnow, theDuckComesBack, theHatchShuts } from "./halt-shop.ts";
import type { SightList } from "./list.ts";

export const halt: SightList = {
  sights: [
    { hall: 1, side: 1, load: suitcaseInTheSnow },
    { hall: 4, side: -1, load: duckForATicket },
    // The suitcases of the ride roll along on the right.
    { hall: 23, side: -1, load: theHatchShuts },
    { hall: 41, side: -1, load: theDuckComesBack },
  ],
};
