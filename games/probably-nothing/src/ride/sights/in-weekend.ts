import type { SightList } from "./list.ts";
import { OneInOneOut } from "./one-in-one-out.ts";
import { bankIsShut, bankOpens, sundayRadio } from "./umbrella-weekend.ts";

export const weekend: SightList = {
  sights: [
    { hall: 2, side: 1, x: 2.18, turn: 0.25, load: bankIsShut },
    { hall: 6, side: 1, into: 8.75, seenFrom: 5.8, load: OneInOneOut.load },
    { hall: 14, side: 1, x: 2.02, turn: 0.2, seenFrom: 5.8, load: sundayRadio },
    { hall: 19, side: 1, x: 2.13, turn: 0.25, seenFrom: 6, load: bankOpens },
  ],
};
