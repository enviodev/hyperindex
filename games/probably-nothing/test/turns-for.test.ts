import { expect, test } from "vitest";
import { turnsFor } from "../src/engine/turns-for.ts";

test("the head keeps still for a pointer in the middle of the picture, and turns evenly towards the sides, without a jump", () => {
  const steps = Array.from({ length: 201 }, (_, i) => turnsFor(i / 100 - 1));
  const most = Math.max(...steps.slice(1).map((turned, i) => turned - steps[i]!));
  expect({ middle: [-0.3, 0, 0.3].map((at) => Math.abs(turnsFor(at))), sides: [-1, 1, 1.4].map((at) => Number(turnsFor(at).toFixed(6))), neverBack: steps.slice(1).every((turned, i) => turned >= steps[i]!), isEven: most < 0.02 }).toEqual({ middle: [0, 0, 0], sides: [-1, 1, 1], neverBack: true, isEven: true });
});
