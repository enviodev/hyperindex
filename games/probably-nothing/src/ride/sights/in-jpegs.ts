import { doorToLand } from "./door-to-land.ts";
import { forHospitals, halfTheDogs } from "./half-the-dogs.ts";
import { land } from "./land.ts";
import type { SightList } from "./list.ts";
import { moneyBack } from "./money-back.ts";
import { monkeysOnTheWall } from "./pictures-of-monkeys.ts";

export const jpegs: SightList = {
  wears: ["holder"],
  sights: [
    { hall: 2, side: 1, x: 1.97, turn: 0.25, seenFrom: 6, load: halfTheDogs },
    { hall: 4, side: 1, x: 1.99, turn: 0.25, load: forHospitals },
    { hall: 6, side: 1, x: 2.05, turn: 0.25, load: monkeysOnTheWall },
    { hall: 9, side: 1, x: 1.93, turn: 0.2, load: doorToLand },
    { hall: 30, side: -1, x: 2.05, turn: 0.25, seenFrom: 6.8, load: land },
    { hall: 36, side: 1, x: 1.98, turn: 0.25, seenFrom: 5.6, load: moneyBack },
  ],
};
