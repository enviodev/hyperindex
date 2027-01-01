import { expect, test } from "vitest";
import { holdEveryTag } from "./held-tags.ts";
import { openWorld } from "./world.ts";

// ./held-tags.late.ts holds a finger on the tags of every ride.
test("a finger that stays on a tag turns it over, and there is the time to read its other side", async () => {
  const { held, wrong } = await holdEveryTag(await openWorld(), "genesis", 3);
  expect({ held, wrong }).toEqual({ held: 3, wrong: [] });
});
