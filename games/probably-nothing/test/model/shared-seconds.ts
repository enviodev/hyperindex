import type { Booked } from "../shared/booked.ts";

/**
 * The evening of somebody who stops for nothing, from START to the last word of the good ending, as `pnpm show:seconds` measured it when the files in
 * test/shared/booked were last emptied. Whatever is booked there comes on top. `spoken` is what `plot()` came to on that day.
 */
export const MEASURED = { seconds: 1215.1, spoken: 565.2, on: "2026-12-30" } as const;
/** Nobody should have to sit for longer. */
export const MOST_SECONDS = 1223;

export interface Evening {
  /** To the nearest second: the clock of the run that measures it goes by halves. */
  seconds: number;
  /** Who makes it longer, and by how much. */
  longer: string[];
  /** Spoken since then without having been booked. Words that were cut and booked leave no room for others. */
  unbooked: number;
}
export function evening(booked: Readonly<Record<string, Booked>>, spoken: number): Evening {
  const rows = Object.entries(booked).flatMap(([who, { seconds = [] }]) => seconds.map((row) => ({ who, ...row })));
  const sumOf = (some: typeof rows) => some.reduce((sum, { adds }) => sum + adds, 0);
  return {
    seconds: Math.round(MEASURED.seconds + sumOf(rows)),
    longer: rows.filter(({ adds }) => adds > 0).map(({ who, where, adds, why }) => `${who}, ${where}: ${adds} s, ${why}`),
    unbooked: Math.max(0, spoken - MEASURED.spoken - sumOf(rows.filter(({ isWaiting }) => !isWaiting))),
  };
}
