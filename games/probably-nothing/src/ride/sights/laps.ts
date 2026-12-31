import { Random } from "../../engine/math.ts";

/** What a scene does again and again, `every` so many seconds. */
export interface Laps {
  every: number;
  /** Whose it is: two scenes don't rest at the same moments, and one always does at the same ones. */
  seed: string;
}
export interface Lap {
  /** Seconds since it began. While the scene rests after it, it stays at `every`, where everything is as at 0. */
  part: number;
  /** Counted from 0. */
  lap: number;
  /** Something nearly goes wrong in it, if the scene has anything that can. */
  isFumble: boolean;
}

/** Laps that are worked out at once. After them come as many others, drawn from the next seed. */
const MANY = 40;
/** Seconds of stillness after a lap: mostly short, and now and then long enough to wonder. */
const RESTS = { least: 0.15, more: 1.25 };
/** The first one comes when a round has been seen twice, or three times. After that, so many of them. */
const FUMBLES = { first: [2, 3], share: 0.25 } as const;

interface Table {
  /** Second at which each lap begins, and at last the one at which they are all over. */
  begins: readonly number[];
  fumbles: readonly boolean[];
}
const tables = new Map<string, Table>();
/** `nth` is how many came before it. The very first lap goes as it is meant to, and the second follows at once. */
function tableOf({ every, seed }: Laps, nth: number): Table {
  const name = `${seed}, ${every} s, ${nth}`;
  const known = tables.get(name);
  if (known) return known;
  const random = new Random(name);
  const begins = [0];
  const fumbles: boolean[] = [];
  const first = nth ? 0 : random.pick(FUMBLES.first);
  for (let i = 0; i < MANY; i++) {
    const rests = RESTS.least + RESTS.more * random.next() ** 2;
    begins.push(begins[i]! + every + (nth === 0 && i === 0 ? 0 : rests));
    const goesWrong = random.chance(FUMBLES.share);
    // Never two one after another, not even across two tables.
    fumbles.push(!fumbles[i - 1] && i < MANY - 1 && (i === first && nth === 0 ? true : i > first && goesWrong));
  }
  const table = { begins, fumbles };
  tables.set(name, table);
  return table;
}
/** Where a scene is in what it does. The same second is always the same picture. */
export function lapAt(time: number, laps: Laps): Lap {
  let left = Math.max(0, time);
  for (let nth = 0; ; nth++) {
    const { begins, fumbles } = tableOf(laps, nth);
    if (left >= begins[MANY]!) {
      left -= begins[MANY]!;
      continue;
    }
    let i = 0;
    while (left >= begins[i + 1]!) i++;
    return { part: Math.min(left - begins[i]!, laps.every), lap: nth * MANY + i, isFumble: fumbles[i]! };
  }
}
/** The second at which a lap begins, and what it is like: for what is left lying from it in later ones. */
export function lapNumber(nth: number, laps: Laps): { begins: number; isFumble: boolean } {
  let before = 0;
  for (let i = 0; i < Math.floor(nth / MANY); i++) before += tableOf(laps, i).begins[MANY]!;
  const { begins, fumbles } = tableOf(laps, Math.floor(nth / MANY));
  return { begins: before + begins[nth % MANY]!, isFumble: fumbles[nth % MANY]! };
}
/** A second of a lap, or how one asks a lap for it: something that nearly goes wrong may come later than usual. */
type Moment = number | ((lap: Lap) => number);
/** How often a moment of a lap has come so far. */
function timesOver(time: number, at: Moment, laps: Laps): number {
  if (time < 0) return 0;
  const now = lapAt(time, laps);
  return now.lap + Number(now.part >= (typeof at === "number" ? at : at(now)));
}
/** Whether a moment of a lap lies between two others: for what is heard, so that it stays with what is seen. */
export const passes = (before: number, time: number, at: Moment, laps: Laps): boolean => timesOver(time, at, laps) > timesOver(before, at, laps);
