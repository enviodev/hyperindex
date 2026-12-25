import type { SightList } from "./list.ts";
import { OneInOneOut } from "./one-in-one-out.ts";
import { bankIsShut, bankOpens, sundayRadio } from "./umbrella-weekend.ts";

export const weekend: SightList = {
  sights: [
    { hall: 4, side: 1, x: 2.05, turn: 0.25, load: bankIsShut },
    { hall: 8, side: 1, load: OneInOneOut.load },
    { hall: 34, side: 1, x: 2.05, turn: 0.2, load: sundayRadio },
    { hall: 41, side: 1, x: 2.05, turn: 0.25, load: bankOpens },
  ],
};
