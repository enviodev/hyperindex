import type { SightList } from "./list.ts";
import { OneInOneOut } from "./one-in-one-out.ts";
import { bankIsShut, bankOpens, sundayRadio } from "./umbrella-weekend.ts";

export const weekend: SightList = {
  sights: [
    { hall: 1, side: 1, x: 2.28, turn: 0.25, builtIn: { from: 4.55, to: 7.25, up: 2.95, deep: 0.75 }, load: bankIsShut },
    { hall: 3, side: 1, into: 8.75, seenFrom: 7.4, load: OneInOneOut.load },
    { hall: 5, side: 1, x: 2.02, turn: 0.2, seenFrom: 7.4, load: sundayRadio },
    { hall: 8, side: 1, x: 2.28, turn: 0.25, seenFrom: 6, builtIn: { from: 4.55, to: 7.25, up: 2.95, deep: 0.75 }, load: bankOpens },
  ],
};
