import { expect, test } from "vitest";
import { MORE_FOR_CURIOUS, readLedger } from "./ledger.ts";
import { spend } from "./spend.ts";
import { openWorld } from "./world.ts";

test("whoever looks at each new thing and touches it comes to the good end, and not much later than before anything was added", async () => {
  const most = readLedger().curiousAtFirst + MORE_FOR_CURIOUS;
  const { ended, errors, seconds } = await spend(await openWorld(), "curious");
  expect({ ended, errors, isShortEnough: seconds <= most || seconds }).toEqual({ ended: "good", errors: [], isShortEnough: true });
});
