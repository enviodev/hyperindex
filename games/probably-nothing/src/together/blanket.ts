// The blanket of days: a patch for every day on the tape, a strip for every year, a row for every week. Which day is where, and back.
import { DAY_ONE, dayAfter, daysSince, type PackedMonth } from "./any-day.ts";

/** What `public/data/days/blanket.json` has in it: one digit a day, the number of its wool. */
export interface Blanket {
  from: string;
  wools: string;
}
/** Things in the eight boxes of a lunchtime, from which on it is knitted in the next wool. */
const CUTS = [1, 9, 60, 300, 800, 1200, 1600, 2200] as const;
export const WOOLS = CUTS.length + 1;
/** For a day that nobody has taken yet. */
const NO_WOOL = "-";

/** `months` by name, such as 2015-07. */
export function knit(months: ReadonlyMap<string, PackedMonth>): Blanket {
  const counted = new Map<string, number>();
  for (const [name, { days }] of months) for (const [day, [, , , , blocks]] of Object.entries(days)) counted.set(`${name}-${day}`, blocks.reduce((sum, [, , , , , things]) => sum + things, 0));
  const last = [...counted.keys()].sort().at(-1) ?? DAY_ONE;
  const woolOn = (day: string) => {
    const things = counted.get(day);
    return things === undefined ? NO_WOOL : String(CUTS.filter((cut) => things >= cut).length);
  };
  return { from: DAY_ONE, wools: Array.from({ length: daysSince(last) + 1 }, (_, i) => woolOn(dayAfter(i))).join("") };
}
export const lastDay = ({ wools }: Blanket): string => dayAfter(wools.length - 1);
/** Of a day, counted from the first. Null for one that isn't on the blanket. */
export function woolOf({ wools }: Blanket, day: number): number | null {
  const wool = Number.parseInt(wools[day] ?? NO_WOOL, 10);
  return Number.isNaN(wool) ? null : wool;
}

/** Monday to Sunday. */
export const WEEK = 7;
/** Weeks that a year can begin, end or have a day in. */
export const ROWS = 53;
const FIRST_YEAR = Number(DAY_ONE.slice(0, 4));
export const yearOf = (strip: number): string => String(FIRST_YEAR + strip);
export const stripsOf = (blanket: Blanket): number => Number(lastDay(blanket).slice(0, 4)) - FIRST_YEAR + 1;

export interface Place {
  /** From 0: a year. */
  strip: number;
  /** 0 is a Monday. */
  column: number;
  /** 0 is the week with the first of January in it. */
  row: number;
}
const newYearOf = (strip: number) => `${yearOf(strip)}-01-01`;
const weekdayOf = (day: string) => (new Date(day).getUTCDay() + 6) % 7;
export function placeOf(day: string): Place {
  const strip = Number(day.slice(0, 4)) - FIRST_YEAR;
  const at = daysSince(day) - daysSince(newYearOf(strip)) + weekdayOf(newYearOf(strip));
  return { strip, column: at % WEEK, row: Math.floor(at / WEEK) };
}
/** The first and the last day of a strip. */
export function endsOf(blanket: Blanket, strip: number): [first: string, last: string] {
  const [first, last] = [newYearOf(strip), `${yearOf(strip)}-12-31`];
  return [first < blanket.from ? blanket.from : first, last > lastDay(blanket) ? lastDay(blanket) : last];
}
/** The day at a place, or the nearest one of that year. A place need not be a whole one: 6.9 is still a Sunday. */
export function dayNear(blanket: Blanket, { strip, column, row }: Place): string {
  const [first, last] = endsOf(blanket, strip);
  const weekday = Math.min(WEEK - 1, Math.max(0, Math.floor(column)));
  const day = dayAfter(daysSince(newYearOf(strip)) - weekdayOf(newYearOf(strip)) + Math.floor(row) * WEEK + weekday);
  return day < first ? first : day > last ? last : day;
}
/** So many days on from one, but never off the blanket. */
export function dayFurther(blanket: Blanket, day: string, days: number): string {
  return dayAfter(Math.min(blanket.wools.length - 1, Math.max(0, daysSince(day) + days)));
}

// ---- How it is laid out, in patches, from its upper left corner ----

const EDGE = { side: 1.5, top: 4.6, bottom: 1.5 } as const;
/** Between one year and the next. */
export const SEAM = 0.8;
export const STEP = WEEK + SEAM;
export const sizeOf = (blanket: Blanket): { across: number; down: number } => ({ across: EDGE.side * 2 + stripsOf(blanket) * STEP - SEAM, down: EDGE.top + ROWS + EDGE.bottom });
/** The upper left corner of a patch. */
export const cornerOf = ({ strip, column, row }: Place): { x: number; y: number } => ({ x: EDGE.side + strip * STEP + column, y: EDGE.top + row });
/** Which strip a point is on, or next to, and where on it. */
export function placeAt(blanket: Blanket, x: number, y: number): Place {
  const strip = Math.min(stripsOf(blanket) - 1, Math.max(0, Math.floor((x - EDGE.side + SEAM / 2) / STEP)));
  return { strip, column: x - EDGE.side - strip * STEP, row: y - EDGE.top };
}
/** What isn't knitted yet: the rest of the last row, and everything under it. From `x` to the right, and from `y` down. */
export function unfinished(blanket: Blanket): { row: { x: number; y: number }; below: { x: number; y: number } } {
  const last = placeOf(lastDay(blanket));
  const { x, y } = cornerOf(last);
  return { row: { x: x + 1, y }, below: { x: cornerOf({ ...last, column: 0 }).x - SEAM / 2, y: y + 1 } };
}
