import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Stay } from "../test/model/evening.ts";
import { enter, GUESTS, type GuestId, type Ledger, MOST_SECONDS, placesOf, readLedger, sumOf, type Told } from "../test/model/ledger.ts";
import type { Booked } from "../test/shared/booked.ts";

const HELP = `Where the seconds of an evening go, for somebody who stops for nothing, at a computer and on a phone, and for somebody who looks at each new thing and touches it, once.

  node scripts/show-seconds.ts                          prints them, place by place, and what has changed
  node scripts/show-seconds.ts --because "why"          and writes them down in test/model/ledger.json
  node scripts/show-seconds.ts --because "why" --saved-by "another why"
                                                        for whoever spends seconds that somebody else has saved`;
/** With the seconds that `plot()` says are spoken. */
type Shown = Told & { spoken: number };
const WHO: Record<GuestId, string> = { plain: "Stops for nothing", plainOnPhone: "Stops for nothing, on a phone", curious: "Looks at each new thing and touches it, once" };
const root = new URL("..", import.meta.url);
const LEDGER = new URL("test/model/ledger.json", root);
const BOOKED = new URL("test/shared/booked/", root);

const { values } = parseArgs({ options: { because: { type: "string" }, "saved-by": { type: "string" }, help: { type: "boolean" } } });
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const evenings = Object.fromEntries(await Promise.all(GUESTS.map(async (who) => [who, await eveningOf(who)] as const))) as Record<GuestId, Shown>;
const written: Ledger = readLedger();
const booked = await readBooked();

for (const who of GUESTS) print(who, evenings[who], written.places[who] ?? {});
const places = Object.fromEntries(GUESTS.map((who) => [who, placesOf(evenings[who])])) as Ledger["places"];
const [plain, onPhone, curious] = GUESTS.map((who) => sumOf(places[who])) as [number, number, number];
console.log(`\nWhoever stops for nothing takes ${told(plain)}, and ${told(onPhone)} on a phone, of ${told(MOST_SECONDS)} at most. Whoever is curious takes ${told(curious)}.`);
if (booked.length > 0) {
  console.log("\nBooked in test/shared/booked:");
  for (const { by, where, adds, why } of booked) console.log(`  ${by}: ${adds > 0 ? "+" : ""}${adds} s in ${where}. ${why}`);
}
if (values.because) {
  try {
    const next = enter(written, { places, spoken: evenings.plain.spoken }, values.because, values["saved-by"]);
    writeFileSync(LEDGER, `${JSON.stringify(next, null, 2)}\n`);
    console.log("\nWritten down in test/model/ledger.json.");
  } catch (error) {
    console.error(`\n${(error as Error).message}`);
    process.exitCode = 1;
  }
}

/** The game's own modules need the page that vitest makes for them. */
async function eveningOf(who: GuestId): Promise<Shown> {
  mkdirSync(new URL(".cache/", root), { recursive: true });
  const into = new URL(`.cache/evening-${who}.json`, root).pathname;
  let said = "";
  const run = spawn("pnpm", ["exec", "vitest", "run", "--config", "test/model/vitest.config.ts", "test/model/evening.show.ts", "--maxWorkers=1"], { cwd: root, env: { ...process.env, MODEL: "show", WHO: who, INTO: into } });
  for (const stream of [run.stdout, run.stderr]) stream.on("data", (part: Buffer) => (said += part.toString()));
  const code = await new Promise((done) => run.on("close", done));
  if (code !== 0) throw new Error(`The ${who} evening never came to its end.\n${said}`);
  return JSON.parse(readFileSync(into, "utf8")) as Shown;
}
async function readBooked(): Promise<{ by: string; where: string; adds: number; why: string }[]> {
  if (!existsSync(BOOKED)) return [];
  const files = readdirSync(BOOKED).filter((name) => name.endsWith(".ts"));
  const all = await Promise.all(files.map(async (name) => ({ name, booked: ((await import(new URL(name, BOOKED).href)) as { default: Booked }).default })));
  return all.flatMap(({ name, booked: { seconds = [] } }) => seconds.map((entry) => ({ by: name.replace(/\.ts$/, ""), ...entry })));
}
function told(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")} (${whole} s)`;
}
function print(who: GuestId, { stays, ended, errors, twice }: Told, before: Record<string, number>): void {
  const cell = (value: number) => value.toFixed(1).padStart(9);
  const row = ({ place, seconds, spoken, quiet, job, rolling }: Stay) => `${place.padEnd(26)}${[seconds, spoken, quiet, job, rolling].map(cell).join("")}`;
  const sum = (key: keyof Omit<Stay, "place">) => stays.reduce((all, stay) => all + stay[key], 0);
  console.log(`\n${WHO[who]}`);
  console.log(`${"".padEnd(26)}${["seconds", "spoken", "quiet", "at a job", "rolling"].map((name) => name.padStart(9)).join("")}`);
  for (const stay of stays) {
    const was = before[stay.place];
    const by = was === undefined ? 0 : stay.seconds - was;
    console.log(row(stay) + (Math.abs(by) > 0.5 ? `   ${by > 0 ? "+" : ""}${by.toFixed(1)}` : ""));
  }
  console.log(row({ place: "all of it", seconds: sum("seconds"), spoken: sum("spoken"), quiet: sum("quiet"), job: sum("job"), rolling: sum("rolling") }));
  if (ended !== "good") console.log(`It didn't come to the good ending: ${ended}`);
  for (const line of twice) console.log(`Said ${line}`);
  for (const error of errors) console.log(`Broken: ${error}`);
}
