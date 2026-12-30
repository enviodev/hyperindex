import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { recordRide } from "./recording.ts";
import { PLAYINGS } from "./rides-judged.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
const { "by mouse": byMouse, "by touch": byTouch, "only looks": onlyLooks } = PLAYINGS;

/** Whatever is found in a ride can only be looked for if the ride comes back. */
test.each(RIDES)("the ride %s is the same one again for whoever does the same, whether or not somebody looks at it", async (id) => {
  const world = await opening;
  // The first of a kind keeps things for the others.
  await recordRide(world, { ride: id, player: "does it", screen: "computer", until: 1 });
  const [first, again] = [[], []] as [string[], string[]];
  for (const { player, screen } of [byMouse, byTouch, onlyLooks]) {
    first.push((await recordRide(world, { ride: id, player, screen })).hashes.all);
    again.push((await recordRide(world, { ride: id, player, screen, isLookedAt: player === "does it" })).hashes.all);
  }
  expect(again).toEqual(first);
});
