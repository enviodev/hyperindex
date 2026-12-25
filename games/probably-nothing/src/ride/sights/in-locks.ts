import type { SightList } from "./list.ts";
import { leftOverCoins, makersTiptoeOut, newLockAndALamp } from "./neighbours-locks.ts";
import { twelveWords } from "./twelve-words.ts";

export const locks: SightList = {
  wears: ["builder", "rescuer"],
  sights: [
    { hall: 6, side: 1, load: makersTiptoeOut },
    { hall: 10, side: -1, load: twelveWords },
    { hall: 14, side: 1, load: leftOverCoins },
    { hall: 26, side: -1, load: newLockAndALamp },
  ],
};
