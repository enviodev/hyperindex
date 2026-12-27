// Whoever stands beside the line fits in between the wagon and the wall.
import { expect, test } from "vitest";
import { fits } from "../src/ride/sights/scene.ts";

test("a duck is as large as it was meant to be where there is room, and smaller beside the wagon and the wall, but never tiny", () => {
  const ahead = 0, aside = Math.PI / 2;
  expect([fits(1.9, 1.2, ahead), fits(-1.2, 1.2, ahead), fits(1.3, 1.2, aside), fits(2.75, 1, ahead), fits(0.8, 1.4, ahead)].map((share) => Math.round(share * 100))).toEqual([100, 97, 87, 83, 76]);
});
