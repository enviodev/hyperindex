import { firstLine } from "./first-line.ts";
import { friesEggs, noisyShed } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { twoPizzas } from "./two-pizzas.ts";

export const genesis: SightList = {
  sights: [
    { hall: 1, side: 1, x: 2.05, turn: 0.22, seenFrom: 7.2, builtIn: { from: 6.1, to: 7.5, up: 3.1, deep: 0.45 }, load: twoPizzas },
    { hall: 2, side: -1, x: 1.95, turn: 0.25, seenFrom: 6.4, load: friesEggs },
    { hall: 3, side: 1, x: 2.05, turn: 0.3, load: firstLine },
    { hall: 6, side: 1, x: 2.14, turn: 0.12, builtIn: { from: 5.65, to: 6.65, up: 1.5, deep: 0.35 }, load: noisyShed },
  ],
};
