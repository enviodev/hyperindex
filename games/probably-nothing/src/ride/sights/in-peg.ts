import { forTheRoof, theFold, twoWindows } from "./kitchen.ts";
import type { SightList } from "./list.ts";
import { oneSmallDoor } from "./one-small-door.ts";

export const peg: SightList = {
  sights: [
    { hall: 1, side: 1, x: 2.05, turn: 0.25, builtIn: { from: 7.3, to: 7.75, up: 2.8, deep: 0.6 }, load: forTheRoof },
    { hall: 3, side: 1, x: 2.05, turn: 0.25, builtIn: { from: 7.3, to: 7.75, up: 2.8, deep: 0.6 }, load: theFold },
    { hall: 6, side: -1, x: 2.07, turn: 0.25, builtIn: { from: 4.85, to: 7.2, up: 2.8, deep: 0.45 }, load: oneSmallDoor },
    { hall: 7, side: 1, x: 2.07, turn: 0.25, builtIn: { from: 5.8, to: 7.7, up: 2.9, deep: 0.7 }, load: twoWindows },
  ],
};
