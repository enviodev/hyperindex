import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { remarksOn } from "./remarks.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
// On a phone the eyes rest on fewer things.
test.each([["computer", 20], ["phone", 1]] as const)("on a %s nobody who looks at one thing after the other hears half a sentence about any", async (screen, atLeast) => {
  const world = await opening, cut: string[] = [];
  let said = 0;
  for (const ride of RIDES) {
    const one = await remarksOn(world, ride, screen);
    said += one.said;
    cut.push(...one.cut);
  }
  expect({ isEnough: said >= atLeast, cut }).toEqual({ isEnough: true, cut: [] });
});
