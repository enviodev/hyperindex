import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { RIDES } from "../src/together/rides.ts";
import type { Sign } from "../test/model/texts.ts";

const HELP = `Everything that is written on a ride, and whether anybody can read it: where it is, what it is there for, how high its letters are at best, how its ink stands out from its ground, and for how long it can be read.

  node scripts/list-words.ts <ride>
  node scripts/list-words.ts genesis dao       both of them, about a minute each
  node scripts/list-words.ts                   all of them
  node scripts/list-words.ts dao --red         only what is too small, too pale or gone too soon

The rides are ${RIDES.join(", ")}.`;
const { positionals, values } = parseArgs({ allowPositionals: true, options: { red: { type: "boolean" }, help: { type: "boolean" } } });
if (values.help || positionals.some((ride) => !RIDES.some((id) => id === ride))) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
const root = new URL("..", import.meta.url);
mkdirSync(new URL(".cache/", root), { recursive: true });
const into = new URL(".cache/words.json", root).pathname;

interface Row {
  place: string;
  kind: string;
  text: string;
  pixels: Partial<Record<Sign["screen"], number>>;
  seconds: Partial<Record<Sign["screen"], number>>;
  contrast: number | null;
  faults: string[];
}
const number = (value: number | null | undefined): string => (value === undefined ? "" : value === null ? "?" : value.toFixed(1)).padStart(6);
console.log(`${"hall".padEnd(14)}${"what for".padEnd(12)}${"px, mouse".padStart(10)}${"phone".padStart(6)}${"K".padStart(6)}${"s, mouse".padStart(10)}${"phone".padStart(6)}  words`);
for (const ride of positionals.length > 0 ? positionals : RIDES) {
  const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "test/model/vitest.config.ts", "test/model/words.show.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, MODEL: "show", RIDE: ride, INTO: into } });
  if (run.status !== 0) {
    const told = run.stdout + run.stderr;
    console.error(/Error: (.*)/.exec(told)?.[1] ?? told);
    process.exit(1);
  }
  const { signs, faults } = JSON.parse(readFileSync(into, "utf8")) as { signs: Sign[]; faults: { place: string; text: string; says: string }[] };
  const rows = new Map<string, Row>();
  for (const { hall, side, kind, screen, lines } of signs) for (const { text, pixels, seconds, contrast } of lines) {
    const place = hall < 0 ? side : `${hall} ${side}`, key = `${place} ${text}`;
    const row = rows.get(key) ?? { place, kind: kind ?? "?", text, pixels: {}, seconds: {}, contrast, faults: faults.filter((fault) => fault.place === place && fault.text === text).map(({ says }) => says) };
    row.pixels[screen] = Math.max(row.pixels[screen] ?? 0, pixels);
    row.seconds[screen] = Math.max(row.seconds[screen] ?? 0, seconds);
    row.contrast ??= contrast;
    rows.set(key, row);
  }
  console.log(`\n${ride}`);
  for (const { place, kind, text, pixels, seconds, contrast, faults: wrong } of [...rows.values()].sort((one, other) => one.place.localeCompare(other.place, "en", { numeric: true }))) {
    if (values.red && wrong.length === 0) continue;
    console.log(`${place.padEnd(14)}${kind.padEnd(12)}${number(pixels.computer).padStart(10)}${number(pixels.phone)}${number(contrast)}${number(seconds.computer).padStart(10)}${number(seconds.phone)}  ${text}${wrong.length > 0 ? `   << ${wrong.join(", ")}` : ""}`);
  }
}
