import { DogCoins } from "./coin-maker.ts";
import { Land } from "./land.ts";
import type { SightList } from "./list.ts";

export const jpegs: SightList = {
  sights: [
    { hall: 10, side: -1, load: Land.load },
    { hall: 36, side: 1, load: DogCoins.load },
  ],
};
