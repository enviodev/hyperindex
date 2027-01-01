import { doorToLand } from "./door-to-land.ts";
import { forHospitals, halfTheDogs } from "./half-the-dogs.ts";
import { land } from "./land.ts";
import type { SightList } from "./list.ts";
import { moneyBack } from "./money-back.ts";
import { monkeysOnTheWall } from "./pictures-of-monkeys.ts";

export const jpegs: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.88, turn: 0.02, seenFrom: 6, builtIn: { from: 6.1, to: 6.8, up: 2.95, deep: 0.25 }, load: halfTheDogs },
    { hall: 2, side: 1, x: 1.91, turn: 0.08, builtIn: { from: 6.8, to: 7.1, up: 2.85, deep: 0.2 }, load: monkeysOnTheWall },
    { hall: 7, side: -1, x: 2.0, turn: 0.25, seenFrom: 5.2, load: land },
    { hall: 8, side: 1, x: 1.79, turn: 0.2, seenFrom: 5.6, load: moneyBack },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 1, side: -1, x: 2.03, turn: 0.05, builtIn: { from: 6.35, to: 7.4, up: 3.15, deep: 0.2 }, load: forHospitals },
    { hall: 7, side: 1, x: 1.96, turn: 0.02, builtIn: { from: 6.4, to: 7.55, up: 2.6, deep: 0.25 }, load: doorToLand },
  ],
};
