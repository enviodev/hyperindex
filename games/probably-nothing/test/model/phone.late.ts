// Every ride on a phone held upright. It takes a minute and a half; ./phone.check.ts looks at one of them.
import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { byPhone, keepsWhereTurned, wrongOnPhone } from "./phone.ts";
import { openWorld } from "./world.ts";

test("on an upright phone most of the picture is what is near, nothing that is needed is cut off, and the view never lurches", async () => {
  const world = await openWorld();
  const wrong: string[] = [];
  for (const ride of RIDES) wrong.push(...wrongOnPhone(await byPhone(world, { ride })));
  expect(wrong).toEqual([]);
});

test("whoever turns the view while something is told of keeps it where they have turned it, on other rides too", async () => {
  const world = await openWorld();
  const kept = { dao: await keepsWhereTurned(world, "dao"), jpegs: await keepsWhereTurned(world, "jpegs") };
  expect(kept).toEqual({ dao: { "towards it": true, "away from it": true }, jpegs: { "towards it": true, "away from it": true } });
});
