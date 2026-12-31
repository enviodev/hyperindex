// Every ride on a phone held upright. It takes a minute and a half; ./phone.check.ts looks at one of them.
import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { byPhone, wrongOnPhone } from "./phone.ts";
import { openWorld } from "./world.ts";

test("on an upright phone most of the picture is what is near, nothing that is needed is cut off, and the view never lurches", async () => {
  const world = await openWorld();
  const wrong: string[] = [];
  for (const ride of RIDES) wrong.push(...wrongOnPhone(await byPhone(world, { ride })));
  expect(wrong).toEqual([]);
});
