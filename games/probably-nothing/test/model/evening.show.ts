import { writeFileSync } from "node:fs";
import { test } from "vitest";
import type { GuestId } from "./ledger.ts";
import { plot, spokenIn } from "./plot.ts";
import { screenOf, spend } from "./spend.ts";
import { openWorld } from "./world.ts";

// Run by ../../scripts/show-seconds.ts, which prints it.
const { WHO, INTO } = process.env;
test(`a whole ${WHO} evening`, async () => {
  const evening = await spend(await openWorld({ size: screenOf(WHO as GuestId) }), WHO as GuestId);
  writeFileSync(INTO!, JSON.stringify({ ...evening, spoken: spokenIn(plot()) }));
});
