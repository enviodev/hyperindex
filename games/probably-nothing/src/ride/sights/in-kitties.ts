import type { SightList } from "./list.ts";
import { queueOfCats, secondWindow, twoCats } from "./queue-of-cats.ts";

export const kitties: SightList = {
  sights: [
    { hall: 1, side: 1, x: 2.05, turn: 0.25, seenFrom: 6.8, load: twoCats },
    { hall: 2, side: 1, x: 2.17, turn: 0.12, builtIn: { from: 6.8, to: 7.85, up: 3.05, deep: 0.2 }, load: queueOfCats },
    { hall: 7, side: 1, x: 2.27, turn: 0.08, builtIn: { from: 5.9, to: 7.0, up: 3.15, deep: 0.3 }, load: secondWindow },
  ],
};
