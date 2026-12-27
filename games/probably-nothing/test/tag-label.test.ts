import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { mayTakeAll, tagLabel } from "../src/world/tag-label.ts";

const DATA = new URL("../public/data/", import.meta.url);

test("nobody has to know a computer word to read a tag", () => {
  const recorded = readdirSync(DATA)
    .filter((name) => /^level-.*\.json$/.test(name))
    .flatMap((name) => (JSON.parse(readFileSync(new URL(name, DATA), "utf8")) as LevelData).blocks.flatMap(({ targets }) => targets.map(({ label }) => label)));
  const hard = recorded.map(tagLabel).filter((label) => !label.includes('It says "') && /0x|Transfer|Mint|Approv|Swap on|Revert|Blob|Deploy|Block reward|Unaudited|ridiculous|\de-\d/.test(label));
  expect({ hard, some: ["Approved unlimited DAI. To a stranger.", "Minted NFT 0x2bc4…91fa #12", "Block reward: 5 ETH", "Sent a ridiculous number of ETH", "Sent 1.7e-11 ETH"].map(tagLabel) }).toEqual({
    hard: [],
    some: ["May take ALL your DAI", "New: a picture, #12", "5 ETH", "Sent far too many ETH", "Sent next to no ETH"],
  });
});

test("only somebody who lets a machine take everything is warned about it", () => {
  const recorded = ["Approved unlimited DAI. To a stranger.", "Approved ALL of BoredApeYachtClub", "Approval on DAI", "Transfer 2,000 USDT"];
  expect(recorded.map((label) => mayTakeAll({ kind: "approval", label }))).toEqual([true, true, false, false]);
});
