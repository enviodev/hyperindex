import { readFileSync } from "node:fs";
import type { Stay } from "./evening.ts";

/** Seconds from START to the last word: 20.5 minutes are the most that an evening may be. */
export const MOST_SECONDS = 1230;
/** Whoever spends a second while there are more than this names somebody who has saved one. */
export const SPENDS_FREELY_UNTIL = 1224;
/** Seconds that whoever is curious may take longer than what was written down for them. */
export const MORE_FOR_CURIOUS = 90;
/** Seconds that a place may be longer or shorter than what was written down for it. */
export const NOT_THE_SAME = 1;

export const GUESTS = ["plain", "curious"] as const;
export type GuestId = (typeof GUESTS)[number];
/** What an evening was made of, as it is told and compared. */
export interface Told {
  stays: Stay[];
  seconds: number;
  ended: string | null;
  errors: string[];
  /** Lines that were said more than once, and which anybody could hear without being stuck. */
  twice: string[];
}
/** Seconds of each place, and why they aren't what they were. */
export interface Ledger {
  places: Record<GuestId, Record<string, number>>;
  changes: { because: string; adds: number; seconds: number; savedBy?: string }[];
}

const round = (value: number) => Math.round(value * 10) / 10;
export const sumOf = (places: Record<string, number>): number => Object.values(places).reduce((sum, seconds) => sum + seconds, 0);
export const readLedger = (): Ledger => JSON.parse(readFileSync(new URL("./ledger.json", import.meta.url), "utf8")) as Ledger;
export const placesOf = ({ stays }: Told): Record<string, number> => Object.fromEntries(stays.map(({ place, seconds }) => [place, round(seconds)]));
/** Every place that takes another time than the one that is written down. */
export function changed(written: Record<string, number>, now: Record<string, number>): string[] {
  return [...new Set([...Object.keys(written), ...Object.keys(now)])].flatMap((place) => {
    const [before, after] = [written[place], now[place]];
    if (before !== undefined && after !== undefined && Math.abs(after - before) <= NOT_THE_SAME) return [];
    return [`${place}: ${before ?? "nothing"} s are written down, and it takes ${after ?? "no"} s`];
  });
}
/** The ledger with this evening in it. Throws what is wrong with that, if something is. */
export function enter(ledger: Ledger, now: Ledger["places"], because: string, savedBy?: string): Ledger {
  const [before, seconds] = [sumOf(ledger.places.plain), round(sumOf(now.plain))];
  const adds = round(seconds - before);
  if (seconds > MOST_SECONDS) throw new Error(`The evening would take ${seconds} s, and ${MOST_SECONDS} are the most. Nothing was written. Save ${round(seconds - MOST_SECONDS)} s first.`);
  const saving = savedBy === undefined ? undefined : ledger.changes.find((change) => change.because === savedBy && change.adds < 0);
  if (savedBy !== undefined && !saving) throw new Error(`Nobody has saved anything because "${savedBy}". These have: ${ledger.changes.filter((change) => change.adds < 0).map((change) => `"${change.because}"`).join(", ") || "nobody"}. Nothing was written.`);
  if (adds > 0 && seconds > SPENDS_FREELY_UNTIL && !saving) throw new Error(`This adds ${adds} s, and the evening is over ${SPENDS_FREELY_UNTIL} s. Say who has saved them, with --saved-by "their reason". Nothing was written.`);
  return { places: now, changes: [...ledger.changes, { because, adds, seconds, ...(savedBy !== undefined && { savedBy }) }] };
}
