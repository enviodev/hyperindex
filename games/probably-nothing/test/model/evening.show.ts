import { writeFileSync } from "node:fs";
import { test } from "vitest";
import type { GuestId } from "./ledger.ts";
import { spend } from "./spend.ts";
import { openWorld } from "./world.ts";

// Run by ../../scripts/show-seconds.ts, which prints it.
const { WHO, INTO } = process.env;
test(`a whole ${WHO} evening`, async () => {
  writeFileSync(INTO!, JSON.stringify(await spend(await openWorld(), WHO as GuestId)));
});
