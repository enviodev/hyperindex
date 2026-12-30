import type { SightList } from "./list.ts";
import { leftOverCoins, makersTiptoeOut, newLockAndALamp } from "./neighbours-locks.ts";
import { twelveWords } from "./twelve-words.ts";

export const locks: SightList = {
  sights: [
    { hall: 2, side: -1, x: 1.92, turn: 0.25, builtIn: { from: 5.95, to: 7.65, up: 2.8, deep: 0.65 }, load: twelveWords },
    { hall: 6, side: -1, builtIn: { from: 5.95, to: 7.4, up: 2.7, deep: 0.55 }, load: newLockAndALamp },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 2, side: 1, x: 1.92, turn: 0.12, load: makersTiptoeOut },
    { hall: 6, side: 1, x: 2.12, turn: 0.35, load: leftOverCoins },
  ],
};
