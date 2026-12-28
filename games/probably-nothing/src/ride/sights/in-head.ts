import { afterTheFair } from "./after-the-fair.ts";
import { breadForABlueCoin } from "./bread-for-a-blue-coin.ts";
import { CrumbTill, nicerBox } from "./grown-ups.ts";
import type { SightList } from "./list.ts";
import { seriousPapers } from "./serious-papers.ts";

export const head: SightList = {
  sights: [
    { hall: 5, side: 1, load: breadForABlueCoin },
    { hall: 9, side: -1, x: 2, turn: 0.15, seenFrom: 6, load: seriousPapers },
    { hall: 10, side: -1, seenFrom: 5, load: CrumbTill.load },
    // Nobody speaks of these. They are there for whoever looks at the other side.
    { hall: 5, side: -1, x: 1.84, load: afterTheFair },
    { hall: 9, side: 1, x: 1.9, turn: 0.3, load: nicerBox },
  ],
};
