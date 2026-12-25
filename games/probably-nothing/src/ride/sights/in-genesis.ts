import { DogOnACoin } from "./dog-on-a-coin.ts";
import { HomeComputer } from "./home-computer.ts";
import type { SightList } from "./list.ts";
import { SleepingCoin } from "./sleeping-coin.ts";

export const genesis: SightList = {
  sights: [
    { hall: 3, side: 1, load: SleepingCoin.load },
    { hall: 14, side: 1, load: HomeComputer.load },
    { hall: 20, side: -1, load: HomeComputer.loadWithMiner },
    { hall: 26, side: -1, load: DogOnACoin.load },
    { hall: 32, side: -1, load: HomeComputer.load },
  ],
};
