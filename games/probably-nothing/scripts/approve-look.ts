import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { RIDES } from "../src/together/rides.ts";
import { changesIn, readApproved } from "../test/model/approved.ts";

const HELP = `What each stop of a ride looks like was approved and is written down in test/model/approved.json: where its scene is and how large, on a computer
and on a phone, the largest colours of its paint, and the light. Whoever means to change that says why.

  node scripts/approve-look.ts                                                    what looks different now, on all rides (about a minute)
  node scripts/approve-look.ts defi                                               the same for one ride
  node scripts/approve-look.ts defi 6 --because "lifted off the shelf, for the yams covered it"
  node scripts/approve-look.ts defi "scene 6" --because "…"                       where two stops are in one hall
  node scripts/approve-look.ts defi air --because "…"                             fog and exposure
  node scripts/approve-look.ts --changed                                          everything that was ever changed on purpose, and why

The rides are ${RIDES.join(", ")}.`;
const { positionals: [ride, where], values } = parseArgs({ allowPositionals: true, options: { because: { type: "string" }, changed: { type: "boolean" }, help: { type: "boolean" } } });
const isRide = ride === undefined || RIDES.some((id) => id === ride);
if (values.help || !isRide || (where === undefined) !== (values.because === undefined)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
if (values.changed) {
  console.log(changesIn(readApproved()).join("\n") || "Everything looks as it did at first.");
  process.exit(0);
}
const root = new URL("..", import.meta.url);
mkdirSync(new URL(".cache/", root), { recursive: true });
const into = new URL(".cache/approved.json", root).pathname;
const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "test/model/vitest.config.ts", "test/model/approved.show.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, MODEL: "show", RIDES_ASKED: ride ?? RIDES.join(), ...(where ? { WHERE: where, BECAUSE: values.because } : {}), INTO: into } });
if (run.status !== 0) {
  const told = run.stdout + run.stderr;
  console.error(/Error: (.*)/.exec(told)?.[1] ?? told);
  process.exit(1);
}
const told = JSON.parse(readFileSync(into, "utf8")) as string[];
console.log(told.join("\n") || "Everything looks as it was approved.");
if (where) console.log("Written down in test/model/approved.json.");
