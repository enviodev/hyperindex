import { expect, it } from "vitest";
import { headline } from "../src/ride/den-signs.ts";

it("the big board in the last room says how many indexers this player built, and that they are real", () => {
  expect([0, 1, 11].map(headline)).toEqual([
    ["No indexers yet.", "You can build one."],
    ["You built 1 indexer.", "It's real."],
    ["You built 11 indexers.", "They're real."],
  ]);
});
