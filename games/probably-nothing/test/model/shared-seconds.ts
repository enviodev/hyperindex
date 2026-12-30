import type { Booked } from "../shared/booked.ts";

/** The whole game as `pnpm test:whole` last played it, by somebody who stops for nothing: from START to the last word of the good ending. `spoken` is what `plot()` came to on that day. */
export const MEASURED = { seconds: 1223.1, spoken: 578.7, on: "2026-12-30" } as const;
/** Nobody should have to sit for longer. */
export const MOST_SECONDS = 1223;

export interface Evening {
  /** To the nearest second: the clock of the run that measures it goes by halves. */
  seconds: number;
  /** Who makes it longer, and by how much. */
  longer: string[];
  /** Spoken since then without having been booked. */
  unbooked: number;
}
export function evening(booked: Readonly<Record<string, Booked>>, spoken: number): Evening {
  const rows = Object.entries(booked).flatMap(([who, { seconds = [] }]) => seconds.map((row) => ({ who, ...row })));
  const added = rows.reduce((sum, { adds }) => sum + Math.max(0, adds), 0);
  return {
    seconds: Math.round(MEASURED.seconds + rows.reduce((sum, { adds }) => sum + adds, 0)),
    longer: rows.filter(({ adds }) => adds > 0).map(({ who, where, adds, why }) => `${who}, ${where}: ${adds} s, ${why}`),
    unbooked: Math.max(0, spoken - MEASURED.spoken - added),
  };
}
