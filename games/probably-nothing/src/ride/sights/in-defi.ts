import { FoodCoins } from "./coin-maker.ts";
import type { SightList } from "./list.ts";
import { yamIsPlanted, yamIsSorry, yamIsTooBig } from "./the-yam.ts";

export const defi: SightList = {
  sights: [
    { hall: 6, side: -1, x: 1.95, turn: 0.3, seenFrom: 7, load: yamIsPlanted },
    { hall: 8, side: 1, x: 2.1, turn: 0.25, load: yamIsTooBig },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 6, side: 1, load: FoodCoins.load },
    { hall: 8, side: -1, x: 2.22, turn: 0.3, load: yamIsSorry },
  ],
};
