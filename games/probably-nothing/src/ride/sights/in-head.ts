import { CoinOfItself } from "./coin-maker.ts";
import { BondOnACushion, CrumbTill, NearlyAlwaysOpen, NicerBox } from "./grown-ups.ts";
import type { SightList } from "./list.ts";

export const head: SightList = {
  sights: [
    { hall: 12, side: 1, load: CoinOfItself.load },
    { hall: 25, side: 1, load: NicerBox.load },
    { hall: 29, side: 1, load: BondOnACushion.load },
    { hall: 34, side: -1, load: CrumbTill.load },
    { hall: 36, side: -1, load: NearlyAlwaysOpen.load },
  ],
};
