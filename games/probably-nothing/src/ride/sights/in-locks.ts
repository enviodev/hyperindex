import type { SightList } from "./list.ts";
import { leftOverCoins, makersTiptoeOut, newLockAndALamp } from "./neighbours-locks.ts";
import { twelveWords } from "./twelve-words.ts";

export const locks: SightList = {
  sights: [
    { hall: 2, side: -1, x: 1.92, turn: 0.25, load: twelveWords },
    { hall: 6, side: -1, load: newLockAndALamp },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 2, side: 1, x: 1.98, load: makersTiptoeOut },
    { hall: 6, side: 1, x: 2.03, load: leftOverCoins },
  ],
};
