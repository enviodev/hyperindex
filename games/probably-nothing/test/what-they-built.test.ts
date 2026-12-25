import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { whatTheyBuilt } from "../src/ride/what-they-built.ts";

const runs = JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8"));

const code = [
  "indexer.onEvent(",
  '  { contract: "TheDAO", event: "Voted" },',
  "  async ({ event, context }) => {",
  "    const answer = await",
  "      context.Answer.getOrCreate({",
  '        id: "answer", count: 0,',
  "      });",
  "    context.Answer.set({",
  "      ...answer, count: answer.count + 1,",
  "    });",
  "  },",
  ");",
];

it("the poster at the end says what this player's own indexers found, and how long that really took", () => {
  expect([
    whatTheyBuilt({ answered: ["dao", "defi", "weekend"], found: {}, indexers: 4 }, runs),
    // Somebody who came by a link.
    whatTheyBuilt({ answered: [], found: {}, indexers: 0 }, runs),
    // Somebody whose indexer read the chain itself, a little later than ours.
    whatTheyBuilt({ answered: ["head"], found: { head: { answer: "20000000000000000", blocks: 100, milliseconds: 1500 } }, indexers: 1 }, runs),
  ]).toEqual([
    {
      count: 3,
      extra: 1,
      // The funniest first.
      counted: [{ answer: "16", what: "times a yam changed its mind" }, { answer: "5,550", what: "votes, in a club with no boss" }, { answer: "1,388,364,922", what: "dollars through one small door" }],
      blocks: 561_799,
      seconds: 3,
      isRecorded: true,
      code,
    },
    { count: 0, extra: 0, counted: [], blocks: 0, seconds: 0, isRecorded: false, code },
    { count: 1, extra: 0, counted: [{ answer: "20,000,000,000", what: "dollars on the move" }], blocks: 100, seconds: 2, isRecorded: false, code },
  ]);
});
