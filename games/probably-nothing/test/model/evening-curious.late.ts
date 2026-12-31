import { expect, test } from "vitest";
import { MORE_FOR_CURIOUS, readLedger } from "./ledger.ts";
import { spend } from "./spend.ts";
import { openWorld } from "./world.ts";

test("whoever looks at each new thing and touches it comes to the good end, not much later than before anything was added, and hears nothing twice", async () => {
  const most = readLedger().curiousAtFirst + MORE_FOR_CURIOUS;
  const { ended, errors, seconds, twice } = await spend(await openWorld(), "curious");
  expect({ ended, errors, twice, isShortEnough: seconds <= most || seconds }).toEqual({ ended: "good", errors: [], twice: [], isShortEnough: true });
});
