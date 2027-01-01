import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { holdEveryTag } from "./held-tags.ts";
import { openWorld } from "./world.ts";

test("a finger that stays on a tag turns it over on every ride, and there is the time to read its other side", async () => {
  const world = await openWorld(), wrong: string[] = [];
  let all = 0;
  for (const ride of RIDES) {
    const one = await holdEveryTag(world, ride);
    all += one.held;
    wrong.push(...one.wrong);
  }
  expect({ isEnough: all >= 30, wrong }).toEqual({ isEnough: true, wrong: [] });
});
