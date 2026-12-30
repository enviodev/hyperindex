import { writeFileSync } from "node:fs";
import { test } from "vitest";
import { lookOfStops } from "../light/look-of-stops.ts";
import { approve, readApproved, tell, unapproved, writeApproved } from "./approved.ts";
import { openWorld } from "./world.ts";

// Run by ../../scripts/approve-look.ts, which prints it.
const { RIDES_ASKED, WHERE, BECAUSE, INTO } = process.env;
test("what looks different, and what somebody approves of", async () => {
  const world = await openWorld(), approved = readApproved(), told: string[] = [];
  for (const ride of RIDES_ASKED!.split(",")) {
    const now = await lookOfStops(world, ride), moved = unapproved(approved[ride], now);
    if (!WHERE) told.push(...moved.map((one) => tell(ride, one)));
    else {
      // `6` is enough where only one stop is in that hall.
      const all = [...new Set([...Object.keys(now.stops), ...Object.keys(approved[ride]?.stops ?? {})])], fits = all.filter((stop) => stop.endsWith(` ${WHERE}`)), where = fits.length === 1 ? fits[0]! : WHERE;
      const isNew = !approved[ride];
      if (!isNew && !moved.some((one) => one.where === where)) throw new Error(`${ride} ${where} looks as it was approved. ${moved.length > 0 ? `Others don't: ${[...new Set(moved.map((one) => one.where))].join(", ")}.` : "Nothing else on this ride has moved."}`);
      approved[ride] = approve(approved[ride], now, where, BECAUSE ?? "");
      told.push(isNew ? `${ride}: all of it is written down for the first time.` : moved.filter((one) => one.where === where).map((one) => tell(ride, one)).join("\n"));
    }
  }
  if (WHERE) writeApproved(approved);
  writeFileSync(INTO!, JSON.stringify(told));
});
