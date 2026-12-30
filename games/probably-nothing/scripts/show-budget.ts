import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { RIDES } from "../src/together/rides.ts";
import type { ToldCosts, ToldRide } from "../test/model/budget.show.ts";

const HELP = `What each ride and its wagon cost in the dearest of their halls, and what they may: test/budgets.ts has the limits, and says what each column is.

  node scripts/show-budget.ts                all rides
  node scripts/show-budget.ts locks head     some of them
  node scripts/show-budget.ts --lower        and writes down whatever has become less

The rides are ${RIDES.join(", ")}.`;
const { positionals, values } = parseArgs({ allowPositionals: true, options: { lower: { type: "boolean" }, help: { type: "boolean" } } });
if (values.help || !positionals.every((ride) => RIDES.some((id) => id === ride))) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
const root = new URL("..", import.meta.url);
mkdirSync(new URL(".cache/", root), { recursive: true });
const into = new URL(".cache/budget-told.json", root).pathname;
const run = spawnSync("pnpm", ["exec", "vitest", "run", "--config", "test/model/vitest.config.ts", "test/model/budget.show.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, MODEL: "show", ...(values.lower ? { LOWER: "1" } : {}), INTO: into } });
if (run.status !== 0) {
  const told = run.stdout + run.stderr;
  console.error(/Error: (.*)/.exec(told)?.[1] ?? told);
  process.exit(1);
}
// All of them are measured, for a file counts for the first ride that asks for it.
const { rides, desk } = JSON.parse(readFileSync(into, "utf8")) as ToldCosts, told = rides.filter(({ ride }) => positionals.length === 0 || positionals.includes(ride));
const short = (value: number): string => (value >= 10_000 ? `${Math.round(value / 1000)}k` : value >= 100 ? String(Math.round(value)) : String(Number(value.toFixed(2))));
const columns = Object.keys(told[0]!.now) as (keyof ToldRide["now"])[];
// What it costs, and what it may, one above the other.
const rows = [["", ...columns], ...told.flatMap(({ ride, now, limits }) => [[ride, ...columns.map((column) => short(now[column]))], ["  at most", ...columns.map((column) => short(limits[column]))]]), ...([["the wagon", desk.now], ["  at most", desk.limits]] as const).map(([name, costs]) => [name, ...columns.map((column) => (column in costs ? short(costs[column as keyof typeof costs]) : ""))])];
const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
for (const row of rows) console.log(row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join("  "));
console.log();
for (const { ride, dearest, left } of told) console.log(`${ride}: ${dearest}\n  left in the pot: ${left}`);
for (const line of [...told.flatMap(({ tooDear }) => tooDear), ...desk.tooDear]) console.log(`TOO DEAR: ${line}`);
