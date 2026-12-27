import type { SightList } from "./list.ts";
import { queueOfCats, secondWindow, twoCats } from "./queue-of-cats.ts";

export const kitties: SightList = {
  wears: ["catLover"],
  sights: [
    { hall: 2, side: 1, x: 2.05, turn: 0.25, seenFrom: 6.2, load: twoCats },
    { hall: 7, side: 1, x: 2.1, turn: 0.2, load: queueOfCats },
    { hall: 19, side: 1, x: 2.05, turn: 0.2, load: secondWindow },
  ],
};
