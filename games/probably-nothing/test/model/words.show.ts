import { writeFileSync } from "node:fs";
import { test } from "vitest";
import { type Sign, readRide, wrongWithWords } from "./texts.ts";
import { openWorld } from "./world.ts";

// Run by ../../scripts/list-words.ts, which prints it.
const { RIDE, INTO } = process.env;
test(`everything that is written on the ride ${RIDE}`, async () => {
  const world = await openWorld();
  const signs: Sign[] = [];
  for (const screen of ["computer", "phone"] as const) signs.push(...(await readRide(world, RIDE!, screen, { isThorough: true })));
  const faults = wrongWithWords(signs).map(({ hall, side, text, what, screen, number, limit }) => ({ place: hall < 0 ? side : `${hall} ${side}`, text, says: `${what}${screen ? ` on a ${screen}` : ""} (${number}, needs ${limit})` }));
  writeFileSync(INTO!, JSON.stringify({ signs, faults }));
});
