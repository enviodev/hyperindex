import { readFileSync } from "node:fs";
import type { Stay } from "./evening.ts";

/** Seconds from START to the last word: 20.5 minutes are the most that an evening may be. */
export const MOST_SECONDS = 1230;
/** Whoever spends a second while there are more than this names somebody who has saved one. */
export const SPENDS_FREELY_UNTIL = 1224;
/** Seconds that whoever is curious may take longer than they did before anything was added. */
export const MORE_FOR_CURIOUS = 90;
/** Seconds that a place may be longer or shorter than what was written down for it. */
export const NOT_THE_SAME = 1;

export const GUESTS = ["plain", "plainOnPhone", "curious"] as const;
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
  /** Seconds of it that `plot()` came to, spoken. */
  spoken: number;
  /** What the curious evening took before anything was added. It stays, or it would grow a little with everybody who writes something down. */
  curiousAtFirst: number;
  changes: Change[];
}
interface Change {
  because: string;
  adds: number;
  seconds: number;
  savedBy?: string;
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
/** The part of what is spent that is over the line, and that somebody has to have saved. */
const owedBy = ({ adds, seconds }: Pick<Change, "adds" | "seconds">): number => round(Math.max(0, Math.min(adds, seconds - SPENDS_FREELY_UNTIL)));
/** The ledger with this evening in it. Throws what is wrong with that, if something is. */
export function enter(ledger: Ledger, { places: now, spoken }: Pick<Ledger, "places" | "spoken">, because: string, savedBy?: string): Ledger {
  const [before, seconds] = [sumOf(ledger.places.plain), round(sumOf(now.plain))];
  const adds = round(seconds - before);
  if (seconds > MOST_SECONDS) throw new Error(`The evening would take ${seconds} s, and ${MOST_SECONDS} are the most. Nothing was written. Save ${round(seconds - MOST_SECONDS)} s first.`);
  const onPhone = round(sumOf(now.plainOnPhone));
  if (onPhone > MOST_SECONDS) throw new Error(`On a phone the evening would take ${onPhone} s, and ${MOST_SECONDS} are the most. Nothing was written. Save ${round(onPhone - MOST_SECONDS)} s there first.`);
  const [curious, most] = [round(sumOf(now.curious)), ledger.curiousAtFirst + MORE_FOR_CURIOUS];
  if (curious > most) throw new Error(`Whoever is curious would take ${curious} s, and ${most} are the most. Nothing was written. Make what is new shorter to play with.`);
  const saving = savedBy === undefined ? undefined : ledger.changes.find((change) => change.because === savedBy && change.adds < 0);
  if (savedBy !== undefined && !saving) throw new Error(`Nobody has saved anything because "${savedBy}". These have: ${ledger.changes.filter((change) => change.adds < 0).map((change) => `"${change.because}"`).join(", ") || "nobody"}. Nothing was written.`);
  const owed = owedBy({ adds, seconds });
  if (owed > 0 && !saving) throw new Error(`This adds ${adds} s, and the evening is over ${SPENDS_FREELY_UNTIL} s. Say who has saved them, with --saved-by "their reason". Nothing was written.`);
  const left = saving && round(-saving.adds - ledger.changes.filter((change) => change.savedBy === savedBy).reduce((sum, change) => sum + owedBy(change), 0));
  if (left !== undefined && owed > left) throw new Error(`This needs ${owed} s, and of those saved because "${savedBy}" ${left} are left. Nothing was written.`);
  return { ...ledger, places: now, spoken: round(spoken), changes: [...ledger.changes, { because, adds, seconds, ...(savedBy !== undefined && { savedBy }) }] };
}
