import { firstLine } from "./first-line.ts";
import { friesEggs, noisyShed } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { twoPizzas } from "./two-pizzas.ts";

export const genesis: SightList = {
  wears: ["miner"],
  sights: [
    { hall: 2, side: 1, x: 2.05, turn: 0.22, load: twoPizzas },
    { hall: 4, side: -1, x: 2.05, turn: 0.25, seenFrom: 5.4, load: friesEggs },
    { hall: 6, side: 1, x: 2.05, turn: 0.3, load: firstLine },
    { hall: 13, side: 1, x: 2.08, turn: 0.12, load: noisyShed },
  ],
};
