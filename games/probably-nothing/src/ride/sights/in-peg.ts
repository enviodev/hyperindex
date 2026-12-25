import { forTheRoof, theFold, twoWindows } from "./kitchen.ts";
import type { SightList } from "./list.ts";
import { oneSmallDoor } from "./one-small-door.ts";

export const peg: SightList = {
  wears: ["gown"],
  sights: [
    { hall: 4, side: 1, x: 2.05, turn: 0.25, load: forTheRoof },
    { hall: 13, side: 1, x: 2.05, turn: 0.25, load: theFold },
    { hall: 30, side: -1, x: 2.05, turn: 0.25, load: oneSmallDoor },
    { hall: 38, side: 1, x: 2.05, turn: 0.25, load: twoWindows },
  ],
};
