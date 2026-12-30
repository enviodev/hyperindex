/**
 * What stands where on every ride, and where there is room: whoever wants to put something new into a hall looks here first, and then writes it
 * into `NEW_THINGS` of src/ride/hall-book.ts. Metres are into the hall, and outwards from the middle of the line.
 *
 *   node scripts/show-halls.ts            all rides
 *   node scripts/show-halls.ts peg halt   these
 */
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { MORNING_HALLS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";

/** The rides import what their paper looks like, which is of no use without a browser. */
registerHooks({
  load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)),
});
const { bookOf, isFree } = await import("../src/ride/hall-book.ts");
const { HALL_LENGTH } = await import("../src/world/hall-light.ts");
type Entry = ReturnType<typeof bookOf>[number];

const unknown = process.argv.slice(2).filter((name) => !RIDES.includes(name as RideId));
if (unknown.length > 0) throw new Error(`There is no ride called ${unknown.join(", ")}. There are: ${RIDES.join(", ")}`);
const shown = RIDES.filter((ride) => process.argv.length === 2 || process.argv.includes(ride));

/** What asks for a place, by how far from the middle of the line it stands, how large it is round that, and how tall. */
const PLACES = { floor: { x: 1.8, radius: 0.4, tall: 1 }, wall: { x: 3, radius: 0.1, tall: 2.5 } } as const;
const STEP = 0.1;
/** Stretches in which it finds room, from its first edge to its last. */
function freeStretches(book: readonly Entry[], hall: number, side: -1 | 1, { x, radius, tall }: (typeof PLACES)[keyof typeof PLACES]): string {
  const stretches: [from: number, to: number][] = [];
  for (let i = 0; i * STEP + 2 * radius <= HALL_LENGTH; i++) {
    const into = i * STEP + radius;
    if (!isFree(book, { hall, side, into, x, radius, tall })) continue;
    const last = stretches.at(-1);
    if (last && into - radius <= last[1]) last[1] = into + radius;
    else stretches.push([into - radius, into + radius]);
  }
  return stretches.map(([from, to]) => `${from.toFixed(1)}-${to.toFixed(1)}`).join(" ") || "none";
}
const span = ([from, to]: readonly [number, number]): string => `${from.toFixed(1)} to ${to.toFixed(1)}`;

for (const ride of shown) {
  const { blocks } = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  const hashes = (ride === "morning" ? blocks.slice(-MORNING_HALLS) : blocks).map(({ hash }) => hash);
  const book = bookOf(ride, { hashes });
  console.log(`\n${ride}`);
  for (const hall of hashes.keys()) {
    console.log(`  ${hall}`);
    for (const { owner, side, into, x, y, needs, isBuilt } of book.filter((entry) => entry.hall === hall)) {
      console.log(`     ${["left  ", "middle", "right "][side + 1]} ${span(into).padEnd(12)} out ${span(x).padEnd(12)} up ${span(y).padEnd(12)} ${needs === "spot" ? "" : `claims ${needs === "hall" ? "the hall" : "its side"}, `}${owner}${isBuilt ? "" : " (planned)"}`);
    }
    for (const [name, place] of Object.entries(PLACES)) console.log(`     room on the ${name}: left ${freeStretches(book, hall, -1, place)}, right ${freeStretches(book, hall, 1, place)}`);
  }
}
