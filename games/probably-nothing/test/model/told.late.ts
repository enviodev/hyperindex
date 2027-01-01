// Every line that is told by itself, on both screens. It takes four minutes; ./told.check.ts looks at the ones that would be too early.
import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { outOfSight, SIZES, SIZES_ON_THE_WAY, toldOn, tooSmall } from "./told.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
test.each(["computer", "phone"] as const)("on a %s what is told of can be made out from the first word, is large at the last, and whatever he names is there to be seen", async (screen) => {
  const world = await opening;
  const wrong: string[] = [];
  let lines = 0;
  for (const ride of RIDES) {
    const told = await toldOn(world, { ride, player: "does it", screen }, { readsWords: true });
    lines += told.length;
    wrong.push(...tooSmall(told, SIZES[screen]), ...outOfSight(told));
  }
  expect({ wrong, isEnough: lines >= 45 }).toEqual({ wrong: [], isEnough: true });
});
// On a phone one scene is beside the picture for somebody who had turned away until they were next to it.
test.each([["computer", 0], ["phone", 1]] as const)("on a %s nobody who stops at everything on the way is told of something that is still far off", async (screen, atMost) => {
  const world = await opening;
  const wrong: string[] = [];
  for (const ride of RIDES) wrong.push(...tooSmall(await toldOn(world, { ride, player: "tries everything", screen }), SIZES_ON_THE_WAY[screen]));
  expect({ wrong: wrong.slice(atMost) }).toEqual({ wrong: [] });
});
