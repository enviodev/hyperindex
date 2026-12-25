import { afterTheFair } from "./after-the-fair.ts";
import { breadForABlueCoin } from "./bread-for-a-blue-coin.ts";
import { CrumbTill, NicerBox } from "./grown-ups.ts";
import type { SightList } from "./list.ts";
import { seriousPapers } from "./serious-papers.ts";

export const head: SightList = {
  sights: [
    { hall: 3, side: 1, load: afterTheFair },
    { hall: 14, side: 1, load: breadForABlueCoin },
    { hall: 25, side: 1, load: NicerBox.load },
    { hall: 29, side: -1, load: seriousPapers },
    { hall: 34, side: -1, load: CrumbTill.load },
  ],
};
