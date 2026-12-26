import type { SightList } from "./list.ts";
import { leftOverCoins, makersTiptoeOut, newLockAndALamp } from "./neighbours-locks.ts";
import { twelveWords } from "./twelve-words.ts";

export const locks: SightList = {
  wears: ["builder", "rescuer"],
  sights: [
    { hall: 6, side: 1, x: 1.88, load: makersTiptoeOut },
    { hall: 10, side: -1, x: 1.92, turn: 0.25, load: twelveWords },
    { hall: 14, side: 1, x: 1.95, seenFrom: 6, load: leftOverCoins },
    { hall: 26, side: -1, load: newLockAndALamp },
  ],
};
