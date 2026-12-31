// Every line that is told by itself, on both screens. It takes two minutes; ./told.check.ts looks at the ones that would be too early.
import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { outOfSight, toldOn, tooSmall } from "./told.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
test.each(["computer", "phone"] as const)("on a %s what is told of can be made out from the first word, is large at the last, and whatever he names is there to be seen", async (screen) => {
  const world = await opening;
  const wrong: string[] = [];
  let lines = 0;
  for (const ride of RIDES) {
    const told = await toldOn(world, { ride, player: "does it", screen }, { readsWords: true });
    lines += told.length;
    wrong.push(...tooSmall(told, screen), ...outOfSight(told));
  }
  expect({ wrong, isEnough: lines >= 45 }).toEqual({ wrong: [], isEnough: true });
});
