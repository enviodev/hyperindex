// The wooden machine on a page by itself: what a visitor of somebody else's page has to download, and what it tells them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "vite";
import { expect, it } from "vitest";
import { chapterById } from "../shared/chapters.ts";
import { sayable } from "../shared/indexer-toy.ts";
import type { RecordedRun } from "../shared/recording.ts";
import { blocksASecond } from "../shared/speed.ts";
import { KITTIES_WRONG } from "../src/story/kitties-wrong.ts";
import { formatAnswer } from "../src/story/filled.ts";
import { MACHINE } from "../src/story/machine-words.ts";
import { STORY } from "../src/story/script.ts";

const ROOT = join(import.meta.dirname, "..");
type Built = { output: ({ type: "chunk"; fileName: string; code: string; imports: string[]; modules: Record<string, unknown> } | { type: "asset" })[] };

it("brings nothing of the game but the machine and its corner of the room", async () => {
  const { output } = (await build({ root: ROOT, configFile: false, base: "./", logLevel: "silent", build: { write: false, target: "es2022", rolldownOptions: { input: join(ROOT, "machine.html") } } })) as unknown as Built;
  const chunks = output.filter((part) => part.type === "chunk");
  const first = chunks.find(({ fileName }) => fileName.includes("machine"))!;
  const atOnce = [first, ...first.imports.map((name) => chunks.find(({ fileName }) => fileName === name)!)];
  const modules = atOnce.flatMap(({ modules }) => Object.keys(modules));
  const isOfTheGame = (id: string) => /src\/(game|main|save|services|ride\/ride|cabin\/(cabin|dark)|story\/(script|lines)|world\/tunnel|together\/)|GLTFLoader|engine\/audio/.test(id);
  const kilobytes = atOnce.reduce((sum, { code }) => sum + gzipSync(code).length, 0) / 1000;
  expect({ ofTheGame: modules.filter(isOfTheGame), isLight: kilobytes < 290 }).toEqual({ ofTheGame: [], isLight: true });
}, 60_000);

it("ends with what the recorded run really counted, and how fast", () => {
  const { answer } = chapterById("kitties")!.question!;
  const { startBlock, endBlock, frames } = (JSON.parse(readFileSync(join(ROOT, "public/data/indexers.json"), "utf8")) as Record<string, RecordedRun>)[`kitties-${answer.contract}${answer.event}${answer.measure}`]!;
  const [elapsed, , block, counted] = frames.at(-1)!;
  expect([MACHINE.counted(formatAnswer(counted)), MACHINE.speed(formatAnswer(String(endBlock - startBlock + 1)), sayable(blocksASecond({ block, startBlock, elapsed }))), MACHINE.behind]).toEqual([
    "370,788 kittens!", "Really counted, out of 154,834 blocks, at 47,000 blocks a second.", "There's a whole railway behind this.",
  ]);
});

it("says to a wrong choice what the game says, but for the door that isn't there", () => {
  const { measure, ...same } = STORY.kitties.wrong;
  const { measure: alone, ...here } = MACHINE.wrong;
  expect({ here, alone }).toEqual({ here: same, alone: [measure![0], KITTIES_WRONG["measure"]![1].replace("But the door wants the cats.", "But we wanted the cats.")] });
});
