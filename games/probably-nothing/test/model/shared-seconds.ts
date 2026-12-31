import type { Booked } from "../shared/booked.ts";
import { readLedger, sumOf } from "./ledger.ts";

const { places, spoken } = readLedger();
/**
 * The evening of somebody who stops for nothing, from START to the last word of the good ending, as `pnpm show:seconds --because "why"` last wrote it
 * down. Whatever is booked in test/shared/booked comes on top, so whoever writes the ledger empties the files there that it contains by now.
 */
export const MEASURED = { seconds: sumOf(places.plain), spoken };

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
