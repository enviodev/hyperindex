import { bigCoins } from "./big-coins.ts";
import { ComputerAsleep } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { heldBreath, theyCheer } from "./merge-party.ts";
import { oilRound } from "./oil-round.ts";

export const merge: SightList = {
  sights: [
    { hall: 1, side: 1, x: 1.98, turn: 0.1, builtIn: { from: 5.8, to: 7.9, up: 2.6, deep: 0.45 }, load: oilRound },
    { hall: 2, side: 1, x: 1.98, turn: 0.08, seenFrom: 4.9, load: bigCoins },
    { hall: 6, side: 1, x: 2.14, load: heldBreath },
    { hall: 7, side: -1, seenFrom: 6.2, load: ComputerAsleep.load },
    { hall: 8, side: -1, x: 2.02, turn: 0.12, load: theyCheer },
  ],
};
