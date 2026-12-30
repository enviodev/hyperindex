import { oklabDistance, type Rgb } from "./lens-on-paper.ts";
import type { LookOfAnHour, LookOfARide, LookOfPaints } from "./look-of-rides.ts";

type Hour = "first" | "last";
/** Walls and floors at 4 and 8 m, which are what somebody has round them. */
type Near = Record<"wall" | "floor", Record<"4 m" | "8 m", Rgb>>;
/** Kinds of light that will be changed for good reasons, each once. */
export const KNOWN = { far: "what is seen at 52 m, which takes on the air of its year", sun: "what the sun lies on", gold: "gold" } as const;
export type Known = keyof typeof KNOWN;
/** The colour of everything that light falls on, as it was approved. Where things are and how large is in test/model/approved.json, and what they cost in test/budgets.ts. */
export interface Ledger {
  rides: Record<string, LookOfARide>;
  paints: LookOfPaints;
  /** Never written again: small steps are added up from here. */
  nearAtFirst: Record<string, Record<Hour, Near>>;
  changed: { what: Known; because: string }[];
}
/** Three decimals of a colour, and one of a brightness, are off by no more than this. */
const ROUNDING = 0.3;
/** Two colours side by side can be told apart from about 2 on, and nobody ever sees the old one beside the new one. */
export const MOST_DRIFT = 3;

/** Every value by where it stands: `defi, first, wall, 4 m`. */
function* linesOf(value: unknown, path: readonly string[] = []): Generator<{ path: readonly string[]; value: Rgb | number }> {
  if (typeof value === "number" || Array.isArray(value)) yield { path, value: value as Rgb | number };
  else for (const [name, inner] of Object.entries(value as object)) yield* linesOf(inner, [...path, name]);
}
const linesIn = ({ rides, paints }: Pick<Ledger, "rides" | "paints">) => new Map([...linesOf({ ...rides, paints })].map(({ path, value }) => [path.join(", "), value]));
const knownOf = (line: string): Known | null => (line.endsWith(", 52 m") ? "far" : line.endsWith(", floorInSun") ? "sun" : line.startsWith("paints, gold") ? "gold" : null);
const told = (value: Rgb | number | undefined): string => (value === undefined ? "nothing" : typeof value === "number" ? String(value) : `rgb(${value.join(" ")})`);

/** Every line that isn't what is written down, with how far it has moved. */
export function moved(written: Pick<Ledger, "rides" | "paints">, now: Pick<Ledger, "rides" | "paints">): { line: string; known: Known | null; says: string }[] {
  const [before, after] = [linesIn(written), linesIn(now)];
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((line) => {
    const [was, is] = [before.get(line), after.get(line)];
    const by = was === undefined || is === undefined ? Infinity : typeof was === "number" ? Math.abs((is as number) - was) : oklabDistance(was, is as Rgb);
    return by <= ROUNDING ? [] : [{ line, known: knownOf(line), says: `${line}: ${told(was)} is written down, and it is ${told(is)}${by < Infinity ? `, ${by.toFixed(1)} away` : ""}` }];
  });
}
const nearOf = ({ wall, floor }: LookOfAnHour): Near => ({ wall: { "4 m": wall["4 m"], "8 m": wall["8 m"] }, floor: { "4 m": floor["4 m"], "8 m": floor["8 m"] } });
export const nearIn = (rides: Ledger["rides"]): Ledger["nearAtFirst"] => Object.fromEntries(Object.entries(rides).map(([id, { first, last }]) => [id, { first: nearOf(first), last: nearOf(last) }]));
/** Walls and floors that all changes together have moved too far. */
export const drifted = ({ rides, nearAtFirst }: Pick<Ledger, "rides" | "nearAtFirst">): string[] => {
  const now = new Map([...linesOf(nearIn(rides))].map(({ path, value }) => [path.join(", "), value as Rgb]));
  return [...linesOf(nearAtFirst)].flatMap(({ path, value }) => {
    const line = path.join(", "), by = oklabDistance(value as Rgb, now.get(line) ?? [NaN, NaN, NaN]);
    return by <= MOST_DRIFT ? [] : [`${line}: ${by.toFixed(1)} away from what it was at first, and ${MOST_DRIFT} is the most`];
  });
};

/** The ledger with today's look in it, or what stands against that. */
export function entered(written: Ledger | null, now: Pick<Ledger, "rides" | "paints">, because?: string): Ledger {
  if (!written) return { ...now, nearAtFirst: nearIn(now.rides), changed: [] };
  const after: Ledger = { ...now, nearAtFirst: { ...nearIn(now.rides), ...written.nearAtFirst }, changed: [...written.changed] };
  const tooFar = drifted(after);
  if (tooFar.length > 0) throw new Error(`Walls and floors would no longer be what was approved. Nothing was written.\n${tooFar.join("\n")}`);
  for (const what of new Set(moved(written, now).flatMap(({ known }) => known ?? []))) {
    const earlier = written.changed.find((change) => change.what === what);
    if (earlier) throw new Error(`This moves ${KNOWN[what]}, which was changed already: "${earlier.because}". It was to change once. Nothing was written.`);
    if (!because) throw new Error(`This moves ${KNOWN[what]}, which may change once. Say why, with BECAUSE="…". Nothing was written.`);
    after.changed.push({ what, because });
  }
  return after;
}
/** One line for each colour, so that a change can be read. */
export const asText = (ledger: Ledger): string => `${JSON.stringify(ledger, null, 2).replace(/\[\s+([\d.,\s]+?)\s+\]/g, (_, inside: string) => `[${inside.replace(/\s+/g, " ")}]`).replace(/\{\s+("(?:low|unlit)": [^{}]+?)\s+\}/g, (_, inside: string) => `{ ${inside.replace(/\s+/g, " ")} }`)}\n`;
