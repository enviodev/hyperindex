import { duckForATicket, suitcaseInTheSnow, theHatchShuts, thePriceOfADuck } from "./halt-shop.ts";
import type { SightList } from "./list.ts";

export const halt: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.93, turn: 0.15, load: suitcaseInTheSnow },
    { hall: 2, side: -1, x: 1.76, load: duckForATicket },
    // The suitcases of the ride roll along on the right.
    { hall: 4, side: -1, x: 1.93, load: theHatchShuts },
    { hall: 7, side: -1, x: 1.95, turn: 0.25, load: thePriceOfADuck },
  ],
};
