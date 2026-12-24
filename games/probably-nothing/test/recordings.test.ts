// The static copy of the game plays from public/, so everything a player can pick has to be there.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAPTERS, specFor, type Chapter } from "../shared/chapters.ts";
import { MORE_PRESETS, PRESETS, researchSpec } from "../shared/presets.ts";
import type { IndexerSpec, LevelData } from "../shared/types.ts";
import { PIECES } from "../shared/pieces.ts";
import type { DaoDolls, RecordedReorg, RecordedRun } from "../shared/recording.ts";
import type { Research } from "../server/dyor.ts";
import { everyRecording, voiceKey } from "../src/story/lines.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8"));
const countingFrom = (first: number, count: number) => Array.from({ length: count }, (_, index) => first + index);

const runs = read<Record<string, RecordedRun>>("data/indexers.json");
const pieceRuns = read<Record<string, RecordedRun>>("data/pieces.json");
const researched = read<Research[]>("data/research.json");
const chaptersWithQuestions = CHAPTERS.filter((chapter) => chapter.question);

/** Every indexer a player can put together for a chapter's question. */
const everySpec = (chapter: Chapter): IndexerSpec[] =>
  chapter.question!.contracts.flatMap((option, contract) =>
    option.events.flatMap((_, event) => chapter.question!.measures.map((_, measure) => specFor(chapter, { contract, event, measure }))),
  );
const lastFrame = (id: string) => {
  const [, events, block, answer, status] = runs[id]?.frames.at(-1) ?? [];
  return { events, block, answer, status };
};

describe("levels", () => {
  it.each(CHAPTERS)("$id has a recording of its own blocks", (chapter) => {
    const level = read<LevelData>(`data/level-${chapter.id}.json`);
    // The head is wherever it was when it was recorded.
    const first = chapter.id === "head" ? level.blocks[0]!.number : chapter.fromBlock;
    expect({
      chapter: level.chapter,
      chainId: level.chainId,
      source: level.source,
      blocks: level.blocks.map((block) => block.number),
      hallsWithNothingToRead: level.blocks.filter((block) => block.targets.length === 0).length,
    }).toEqual({
      chapter: chapter.id,
      chainId: chapter.chainId,
      source: "recorded",
      blocks: countingFrom(first, chapter.blocks),
      hallsWithNothingToRead: 0,
    });
  });
});

describe("indexers", () => {
  it.each(chaptersWithQuestions)("$id has a finished run of everything a player can build", (chapter) => {
    const specs = everySpec(chapter);
    const recorded = specs.map(({ id }) => ({ id, startBlock: runs[id]?.startBlock, endBlock: runs[id]?.endBlock, status: lastFrame(id).status }));
    expect(recorded).toEqual(
      specs.map(({ id, startBlock, endBlock }) =>
        endBlock === undefined
          ? { id, startBlock: expect.any(Number), endBlock: expect.any(Number), status: "realtime" }
          : { id, startBlock, endBlock, status: "done" },
      ),
    );
  });

  it("the right indexers found the right answers", () => {
    const answers = chaptersWithQuestions.map((chapter) => {
      const { id } = specFor(chapter, chapter.question!.answer);
      return [id, lastFrame(id).answer];
    });
    expect(Object.fromEntries(answers)).toEqual({
      "dao-000": "5550",
      "kitties-110": "370788",
      "defi-011": "16",
      "jpegs-101": "32477",
      "peg-101": "18574",
      "merge-100": "435746",
      "halt-101": "9475",
      "weekend-011": "1388364922136771",
      "letters-101": "25771",
      // It never stops, so this is what it had counted by the time the recording did.
      "head-000": expect.stringMatching(/^\d{12,}$/),
      "locks-101": "9207",
    });
  });

  it("every contract on the lookup page has a finished run of each of its events", () => {
    const specs = researched.flatMap((found) => found.events.map((_, event) => researchSpec(found, event)));
    expect({
      contracts: researched.map(({ chainId, address }) => ({ chainId, address })),
      runs: specs.map(({ id }) => ({ id, status: lastFrame(id).status })),
    }).toEqual({
      contracts: [...PRESETS, ...MORE_PRESETS].map(({ chainId, address }) => ({ chainId, address })),
      runs: specs.map(({ id }) => ({ id, status: "done" })),
    });
  });
});

describe("pieces", () => {
  const specs = [
    ...chaptersWithQuestions.map((chapter) => specFor(chapter, chapter.question!.answer, undefined, true)),
    ...researched.flatMap((found) => found.events.map((_, event) => researchSpec(found, event, true))),
  ];
  const last = (id: string) => ({ frame: pieceRuns[id]?.frames.at(-1), rows: pieceRuns[id]?.rows?.at(-1) });

  it("every one has a finished run, and found the same answer as the machine without it", () => {
    const recorded = specs.map(({ id, endBlock }) => ({ id, answer: endBlock === undefined ? "moving" : last(id).frame?.[3], status: last(id).frame?.[4] }));
    expect(recorded).toEqual(
      specs.map(({ id, piece, endBlock }) =>
        endBlock === undefined ? { id, answer: "moving", status: "realtime" } : { id, answer: lastFrame(id.replace(`-${piece}`, "")).answer, status: "done" },
      ),
    );
  });

  it("each has something to say about its chapter", () => {
    const facts = chaptersWithQuestions.map((chapter) => [PIECES[chapter.id]!.id, last(specFor(chapter, chapter.question!.answer, undefined, true).id).rows?.[2]?.value]);
    expect(Object.fromEntries(facts)).toEqual({
      ballots: "7.48", kittens: "106", stalls: "970", dollhouses: "25,743", slide: "$0.34", lamps: "50", till: "2,032 → 100",
      sieve: "$1.36 billion", postman: "258", junction: "5", doorbells: "174",
    });
  });

  it("brings at most 60 rows, and nobody's whole address", () => {
    const sets = Object.values(pieceRuns).flatMap(({ rows = [] }) => rows.map(([, set]) => set));
    expect({ most: Math.max(...sets.map((set) => set.length)), addresses: JSON.stringify(sets).match(/0x[0-9a-fA-F]{40}/g) }).toEqual({ most: 60, addresses: null });
  });

  it("the toy chain is recorded taking four bricks back", () => {
    const { events } = read<RecordedReorg>("data/reorg.json");
    const upTo = (first: number, end: number) => countingFrom(first, end - first + 1).map((n) => ({ kind: "brick", n }));
    expect(events.map(([, event]) => event)).toEqual([...upTo(1, 12), { kind: "topple", to: 8 }, ...upTo(9, 17)]);
  });

  it("The DAO paid nine times from inside its own payout", () => {
    const { payouts, calls, depth } = read<DaoDolls>("data/dao-dolls.json");
    expect({ depths: payouts.map((payout) => payout.depth), ether: [...new Set(payouts.map(({ ether }) => ether.toFixed(2)))], calls: calls.length, depth }).toEqual({
      depths: [3, 6, 9, 12, 15, 18, 21, 24, 27], ether: ["258.06"], calls: 81, depth: 29,
    });
  });

  it("all recordings together stay small", () => {
    const folder = new URL("../public/data/", import.meta.url);
    const bytes = readdirSync(folder).reduce((total, name) => total + statSync(new URL(name, folder)).size, 0);
    expect(bytes).toBeLessThan(12_000_000);
  });
});

describe("voices", () => {
  it("every line anybody says has a recording, in the reel that is loaded for it", () => {
    const answers = Object.fromEntries(Object.keys(runs).map((id) => [id, lastFrame(id).answer!]));
    const index = read<Record<string, Record<string, unknown>>>("audio/voices.json");
    const lines = everyRecording(answers);
    const missing = lines.filter(({ reel, who, text }) => !index[reel]?.[voiceKey(who, text)]);
    const reels = [...new Set(lines.map(({ reel }) => reel))];
    // Run `pnpm record:voices` after changing a word. See scripts/record-voices.py for what it needs.
    expect({ missing, reelsWithoutSound: reels.filter((reel) => !existsSync(new URL(`../public/audio/${reel}.mp3`, import.meta.url))) }).toEqual({
      missing: [],
      reelsWithoutSound: [],
    });
  });
});

it("nothing is recorded for a chapter that is gone", () => {
  const levels = readdirSync(new URL("../public/data", import.meta.url)).filter((name) => name.startsWith("level-"));
  expect(levels.sort()).toEqual(CHAPTERS.map(({ id }) => `level-${id}.json`).sort());
});
