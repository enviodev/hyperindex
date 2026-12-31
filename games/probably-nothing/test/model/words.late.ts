// Everything that is written on every ride, on both screens. It takes about ten minutes. What it found on the day that it was
// written is in texts-known.json, with whoever can mend it by `fileOf` in texts.ts: READS=write writes that down again.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import type { Screen } from "./recording.ts";
import { drawnShare, LIMITS, readRide, type Sign, toldOf, type WordsFault, wrongWithWords } from "./texts.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
const FILE = new URL("./texts-known.json", import.meta.url);
/** By ride, by what it is and what it says, and by what is wrong with it. */
type Known = Partial<Record<string, Record<string, Record<string, number>>>>;
const read = (): Known => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Known) : {});
const nameOf = ({ family, text }: WordsFault): string => `${family}: ${text}`;
const whatOf = ({ what, screen }: WordsFault): string => (screen ? `${what} on a ${screen}` : what);
/** A known fault isn't worse for a tenth: somebody looks a moment earlier or later. */
const NO_WORSE = 0.9;
const signs: Sign[] = [];

test.each(RIDES)("on the ride %s nothing new is too small, too pale, or gone too soon", async (ride) => {
  const world = await opening;
  const here: Sign[] = [];
  for (const screen of ["computer", "phone"] satisfies Screen[]) here.push(...(await readRide(world, ride, screen)));
  signs.push(...here);
  const faults = wrongWithWords(here);
  if (process.env["READS"] === "write") {
    const now: Record<string, Record<string, number>> = {};
    for (const fault of faults) now[nameOf(fault)] = { ...now[nameOf(fault)], [whatOf(fault)]: fault.number };
    writeFileSync(FILE, `${JSON.stringify({ ...read(), [ride]: now }, null, 1)}\n`);
    return;
  }
  const known = read()[ride] ?? {};
  expect(faults.filter((fault) => !(fault.number >= (known[nameOf(fault)]?.[whatOf(fault)] ?? Infinity) * NO_WORSE)).map(toldOf)).toEqual([]);
});

test("nothing is waved through", () => {
  const all = wrongWithWords(signs);
  expect({ withoutAKind: all.filter(({ what }) => what === "without a kind").map(toldOf), isTooMuchDrawn: drawnShare(signs) > LIMITS.drawn }).toEqual({ withoutAKind: [], isTooMuchDrawn: false });
});
