import { bigCoins } from "./big-coins.ts";
import { ComputerAsleep } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { heldBreath, theyCheer } from "./merge-party.ts";
import { oilRound } from "./oil-round.ts";

export const merge: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.9, load: oilRound },
    { hall: 2, side: 1, x: 2.17, load: bigCoins },
    { hall: 6, side: 1, x: 2.12, load: heldBreath },
    { hall: 7, side: -1, seenFrom: 6.2, load: ComputerAsleep.load },
    { hall: 8, side: -1, x: 2.05, load: theyCheer },
  ],
};
