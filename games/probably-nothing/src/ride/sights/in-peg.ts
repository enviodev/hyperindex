import { forTheRoof, theFold, twoWindows } from "./kitchen.ts";
import type { SightList } from "./list.ts";
import { oneSmallDoor } from "./one-small-door.ts";

export const peg: SightList = {
  sights: [
    { hall: 1, side: 1, x: 2.05, turn: 0.25, load: forTheRoof },
    { hall: 3, side: 1, x: 2.05, turn: 0.25, load: theFold },
    { hall: 6, side: -1, x: 2.05, turn: 0.25, load: oneSmallDoor },
    { hall: 7, side: 1, x: 2.02, turn: 0.25, load: twoWindows },
  ],
};
