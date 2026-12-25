import { CatCoin, CoinOfItself, DogCoins, FoodCoins } from "./coin-maker.ts";
import { DogOnACoin } from "./dog-on-a-coin.ts";
import { BondOnACushion, CrumbTill, NearlyAlwaysOpen, NicerBox } from "./grown-ups.ts";
import { HatRack } from "./hat-rack.ts";
import { ComputerAsleep, HomeComputer } from "./home-computer.ts";
import { Land } from "./land.ts";
import { LITTLE_RAILWAY_HALLS, LittleRailway } from "./little-railway.ts";
import { OneInOneOut } from "./one-in-one-out.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";
import { SleepingCoin } from "./sleeping-coin.ts";

/** One in two or three halls at most, and each in a hall that nobody else has. `halls` is how many it needs, if more than one. */
export const SIGHTS: Partial<Record<string, readonly (Spot & { load: (host: SightHost, spot: Spot) => Promise<Sight>; halls?: number })[]>> = {
  // Coins from home, and whoever keeps the computers going.
  genesis: [
    { hall: 3, side: 1, load: SleepingCoin.load },
    { hall: 14, side: 1, load: HomeComputer.load },
    { hall: 20, side: -1, load: HomeComputer.loadWithMiner },
    { hall: 26, side: -1, load: DogOnACoin.load },
    { hall: 32, side: -1, load: HomeComputer.load },
  ],
  // A coin of anything at all.
  kitties: [{ hall: 34, side: 1, load: CatCoin.load }],
  defi: [{ hall: 26, side: -1, load: FoodCoins.load }],
  jpegs: [
    { hall: 10, side: -1, load: Land.load },
    { hall: 36, side: 1, load: DogCoins.load },
  ],
  // Nothing is left of the mining but this.
  merge: [{ hall: 36, side: -1, load: ComputerAsleep.load }],
  weekend: [{ hall: 21, side: 1, load: OneInOneOut.load }],
  // The fair is over, and the grown-ups arrive.
  head: [
    { hall: 12, side: 1, load: CoinOfItself.load },
    { hall: 25, side: 1, load: NicerBox.load },
    { hall: 29, side: 1, load: BondOnACushion.load },
    { hall: 34, side: -1, load: CrumbTill.load },
    { hall: 36, side: -1, load: NearlyAlwaysOpen.load },
  ],
  locks: [{ hall: 5, side: 1, load: LittleRailway.load, halls: LITTLE_RAILWAY_HALLS }],
  morning: [{ hall: 11, side: 1, load: HatRack.load }],
};
export const sightHalls = (look: string): number[] => (SIGHTS[look] ?? []).flatMap(({ hall, halls = 1 }) => Array.from({ length: halls }, (_, i) => hall + i));
export const loadSights = (look: string, host: SightHost): Promise<Sight[]> => Promise.all((SIGHTS[look] ?? []).map(({ load, ...spot }) => load(host, spot)));
