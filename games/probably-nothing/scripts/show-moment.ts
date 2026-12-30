import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { RIDES } from "../src/together/rides.ts";
import type { ToldMoment } from "../test/model/moment.show.ts";

const HELP = `Everything that is in the picture at one moment of a ride: its name, how much of the picture it takes, and how near its nearest part is.

  node scripts/show-moment.ts <ride> <second>
  node scripts/show-moment.ts dao 29.5 --phone          on a phone, by touch
  node scripts/show-moment.ts dao 29.5 --only-looks     for somebody who doesn't touch anything
  node scripts/show-moment.ts dao 29.5 --all            also what takes less than a thousandth of it

The rides are ${RIDES.join(", ")}.`;
const { positionals: [ride, second], values } = parseArgs({ allowPositionals: true, options: { phone: { type: "boolean" }, "only-looks": { type: "boolean" }, all: { type: "boolean" }, help: { type: "boolean" } } });
if (values.help || !RIDES.some((id) => id === ride) || !(Number(second) >= 0)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
const root = new URL("..", import.meta.url);
mkdirSync(new URL(".cache/", root), { recursive: true });
const into = new URL(".cache/moment.json", root).pathname;
const how = { player: values["only-looks"] ? "only looks" : "does it", screen: values.phone ? "phone" : "computer" };
const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "test/model/vitest.config.ts", "test/model/moment.show.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, MODEL: "show", RIDE: ride, SECOND: second, HOW: JSON.stringify(how), INTO: into } });
if (run.status !== 0) {
  const told = run.stdout + run.stderr;
  console.error(/Error: (.*)/.exec(told)?.[1] ?? told);
  process.exit(1);
}
const { hall, speed, line, lit, things } = JSON.parse(readFileSync(into, "utf8")) as ToldMoment;
console.log(`The ride ${ride}, second ${second}: hall ${hall}, ${speed.toFixed(1)} m/s.${line ? ` ${line}` : " Nobody speaks."}${lit.length > 0 ? ` Lit: ${lit.join(", ")}.` : ""}\n`);
for (const { name, share, metres } of things) if (values.all || share >= 0.1) console.log(`${share.toFixed(1).padStart(5)}%  ${metres.toFixed(1).padStart(5)} m  ${name}`);
