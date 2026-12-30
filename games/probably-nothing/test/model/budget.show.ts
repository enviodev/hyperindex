import { readFileSync, writeFileSync } from "node:fs";
import { test } from "vitest";
import { dearestDesk, deskTooDear, leftInPot, tellDear, tooDear } from "../budget/judge.ts";
import { type MeasuredRide, measureRide, watchFiles } from "../budget/measure.ts";
import { type Column, DESK, type Desk, deskLimits, limitsOf, MEASURED, type Measured, promisedTo } from "../budgets.ts";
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
export interface ToldCosts {
  rides: ToldRide[];
  desk: { now: Desk; limits: Desk; tooDear: string[] };
}

// Run by ../../scripts/show-budget.ts, which prints it.
const { LOWER, INTO } = process.env;
test("what every ride costs", async () => {
  const world = await openWorld({ size: SCREENS.phone }), measured: MeasuredRide[] = [], rides: ToldRide[] = [];
  watchFiles();
  for (const ride of RIDES) {
    const now = await measureRide(world, ride);
    measured.push(now);
    rides.push({ ride, now: now.costs, limits: limitsOf(ride, promisedTo(ride, BOOKED)), dearest: tellDear(now.dearest), left: leftInPot(ride, BOOKED), tooDear: tooDear(ride, now, BOOKED) });
  }
  const desk = dearestDesk(measured), told: ToldCosts = { rides, desk: { now: desk, limits: deskLimits(), tooDear: deskTooDear(desk) } };
  if (LOWER) writeLower(told);
  writeFileSync(INTO!, JSON.stringify(told));
});
/** Writes down whatever has become less. Nothing is ever raised here. */
function writeLower({ rides, desk }: ToldCosts): void {
  const file = new URL("../budgets.ts", import.meta.url);
  let text = readFileSync(file, "utf8");
  for (const { ride, now } of rides) text = text.replace(new RegExp(`^(  ${ride}: )\\{.*\\}(,)$`, "m"), `$1${lower(MEASURED[ride], now)}$2`);
  text = text.replace(/^(export const DESK: Desk = )\{.*\}(;)$/m, `$1${lower(DESK, desk.now)}$2`);
  writeFileSync(file, text);
}
const lower = <Of extends object>(was: Of, now: Of): string => `{ ${(Object.entries(was) as [Column & keyof Of, number][]).map(([column, value]) => `${column}: ${Math.min(value, asWritten(now[column] as number, column))}`).join(", ")} }`;
const asWritten = (value: number, column: Column): number => (column === "dotsPerDot" ? Math.ceil(value * 100 - 1e-6) / 100 : column === "voicesMb" ? Math.ceil(value * 10 - 1e-6) / 10 : Math.ceil(value));
