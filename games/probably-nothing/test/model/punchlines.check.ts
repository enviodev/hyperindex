import { expect, test } from "vitest";
import { punchlinesOnPhone } from "./punchlines.ts";
import { openWorld } from "./world.ts";

// ./punchlines.late.ts rides them all.
test("on a phone the first ride shows that tags turn over, and leaves the time to read it", async () => {
  const { read, cut } = await punchlinesOnPhone(await openWorld(), "genesis");
  expect({ isAnyRead: read > 0, cut }).toEqual({ isAnyRead: true, cut: [] });
});
