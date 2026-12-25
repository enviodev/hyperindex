import { bigCoins } from "./big-coins.ts";
import { ComputerAsleep } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { heldBreath, theyCheer } from "./merge-party.ts";
import { oilRound } from "./oil-round.ts";

export const merge: SightList = {
  wears: ["miner", "guard", "builder"],
  sights: [
    { hall: 4, side: 1, x: 1.9, load: oilRound },
    { hall: 16, side: 1, load: bigCoins },
    { hall: 27, side: 1, x: 1.85, load: heldBreath },
    { hall: 36, side: -1, load: ComputerAsleep.load },
    { hall: 40, side: -1, x: 1.85, load: theyCheer },
  ],
};
