import { afterTheFair } from "./after-the-fair.ts";
import { breadForABlueCoin } from "./bread-for-a-blue-coin.ts";
import { CrumbTill, nicerBox } from "./grown-ups.ts";
import type { SightList } from "./list.ts";
import { seriousPapers } from "./serious-papers.ts";

export const head: SightList = {
  wears: ["sweeper", "officeWorker"],
  sights: [
    { hall: 3, side: 1, x: 1.84, seenFrom: 5.6, load: afterTheFair },
    { hall: 14, side: 1, load: breadForABlueCoin },
    { hall: 25, side: 1, x: 1.9, turn: 0.3, seenFrom: 5.6, load: nicerBox },
    { hall: 29, side: -1, x: 2, turn: 0.15, seenFrom: 6, load: seriousPapers },
    { hall: 34, side: -1, seenFrom: 5, load: CrumbTill.load },
  ],
};
