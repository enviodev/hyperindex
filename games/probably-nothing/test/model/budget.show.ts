import { readFileSync, writeFileSync } from "node:fs";
import { test } from "vitest";
import { leftInPot, tellDear, tooDear } from "../budget/judge.ts";
import { type MeasuredRide, measureRide, watchFiles } from "../budget/measure.ts";
import { type Column, limitsOf, MEASURED, type Measured, promisedTo } from "../budgets.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { BOOKED } from "../shared/booked.ts";
import { openWorld, SCREENS } from "./world.ts";

export interface ToldRide {
  ride: RideId;
  now: Measured;
  limits: Measured;
  dearest: string;
  left: string;
  tooDear: string[];
}

// Run by ../../scripts/show-budget.ts, which prints it.
const { LOWER, INTO } = process.env;
test("what every ride costs", async () => {
  const world = await openWorld({ size: SCREENS.phone }), told: ToldRide[] = [];
  watchFiles();
  for (const ride of RIDES) {
    const now: MeasuredRide = await measureRide(world, ride);
    told.push({ ride, now: now.costs, limits: limitsOf(ride, promisedTo(ride, BOOKED)), dearest: tellDear(now.dearest), left: leftInPot(ride, BOOKED), tooDear: tooDear(ride, now, BOOKED) });
  }
  if (LOWER) writeLower(told);
  writeFileSync(INTO!, JSON.stringify(told));
});
/** Writes down whatever has become less. Nothing is ever raised here. */
function writeLower(told: readonly ToldRide[]): void {
  const file = new URL("../budgets.ts", import.meta.url);
  let text = readFileSync(file, "utf8");
  for (const { ride, now } of told) {
    const lower = Object.fromEntries((Object.entries(MEASURED[ride]) as [Column, number][]).map(([column, was]) => [column, Math.min(was, asWritten(now[column], column))]));
    text = text.replace(new RegExp(`^  ${ride}: \\{.*\\},$`, "m"), `  ${ride}: { ${Object.entries(lower).map(([column, value]) => `${column}: ${value}`).join(", ")} },`);
  }
  writeFileSync(file, text);
}
const asWritten = (value: number, column: Column): number => (column === "dotsPerDot" ? Math.ceil(value * 100 - 1e-6) / 100 : column === "voicesMb" ? Math.ceil(value * 10 - 1e-6) / 10 : Math.ceil(value));
