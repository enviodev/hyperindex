import { expect, it } from "vitest";
import { headline } from "../src/ride/den-signs.ts";

it("the big board in the last room says how many machines this player built, and that they are real", () => {
  expect([0, 1, 11].map(headline)).toEqual([
    ["No machine yet.", "You can build one."],
    ["You built 1 machine.", "It's real."],
    ["You built 11 machines.", "They're real."],
  ]);
});
