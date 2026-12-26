import { FoodCoins } from "./coin-maker.ts";
import { plantsMoney } from "./kitchen-garden.ts";
import type { SightList } from "./list.ts";
import { yamIsPlanted, yamIsSorry, yamIsTooBig } from "./the-yam.ts";

export const defi: SightList = {
  wears: ["gardener", "nightcap"],
  sights: [
    { hall: 3, side: 1, x: 2.12, turn: 0.2, load: plantsMoney },
    { hall: 20, side: -1, x: 1.95, turn: 0.3, seenFrom: 6, load: yamIsPlanted },
    { hall: 35, side: 1, x: 2.1, turn: 0.25, load: yamIsTooBig },
    { hall: 40, side: -1, x: 2.22, turn: 0.3, load: yamIsSorry },
    { hall: 42, side: 1, seenFrom: 6.2, load: FoodCoins.load },
  ],
};
