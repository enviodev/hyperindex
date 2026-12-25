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
    whatTheyBuilt({ answered: ["dao", "defi", "weekend"], indexers: 4 }, runs),
    // Somebody who came by a link.
    whatTheyBuilt({ answered: [], indexers: 0 }, runs),
  ]).toEqual([
    {
      count: 3,
      extra: 1,
      // The funniest first.
      counted: [{ answer: "16", what: "times a yam changed its mind" }, { answer: "5,550", what: "votes, in a club with no boss" }, { answer: "1,388,364,922", what: "dollars through one small door" }],
      blocks: 561_799,
      seconds: 3,
      code,
    },
    { count: 0, extra: 0, counted: [], blocks: 0, seconds: 0, code },
  ]);
});
