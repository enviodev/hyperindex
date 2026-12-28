import { doorToLand } from "./door-to-land.ts";
import { forHospitals, halfTheDogs } from "./half-the-dogs.ts";
import { land } from "./land.ts";
import type { SightList } from "./list.ts";
import { moneyBack } from "./money-back.ts";
import { monkeysOnTheWall } from "./pictures-of-monkeys.ts";

export const jpegs: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.97, turn: 0.25, seenFrom: 6, load: halfTheDogs },
    { hall: 2, side: 1, x: 2.05, turn: 0.25, load: monkeysOnTheWall },
    { hall: 7, side: -1, x: 2.05, turn: 0.25, seenFrom: 5, load: land },
    { hall: 8, side: 1, x: 1.98, turn: 0.25, seenFrom: 5.6, load: moneyBack },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 1, side: -1, x: 2.1, turn: 0.25, load: forHospitals },
    { hall: 7, side: 1, x: 1.93, turn: 0.2, load: doorToLand },
  ],
};
