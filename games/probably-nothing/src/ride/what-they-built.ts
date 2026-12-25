import { CHAPTERS, type ChapterId, specFor } from "../../shared/chapters.ts";
import { generateIndexer } from "../../shared/generate.ts";
import type { RecordedRun } from "../../shared/recording.ts";
import { formatAnswer } from "../story/lines.ts";

/** What the answer to each question is a number of. */
const COUNTED: Partial<Record<ChapterId, string>> = {
  dao: "votes, in a club with no boss",
  kitties: "kittens born",
  defi: "times a yam changed its mind",
  jpegs: "wallets with land in no game",
  peg: "swaps, to get out",
  merge: "deposits, made on trust",
  halt: "wallets that moved the shop's coin",
  weekend: "dollars through one small door",
  letters: "letters, all still sealed",
  head: "dollars on the move",
  locks: "accounts that can change their locks",
};

/** The board has room for a few, so the ones that make somebody smile come first. */
const FUNNIEST: readonly ChapterId[] = ["kitties", "defi", "dao", "head", "weekend", "letters", "jpegs", "locks", "merge", "peg", "halt"];

export interface Built {
  /** Indexers with the right answer. */
  count: number;
  /** What else was run, wrong ones too. */
  extra: number;
  /** The funniest first. */
  counted: { answer: string; what: string }[];
  /** How many blocks they covered, and how long that took them. */
  blocks: number;
  seconds: number;
  /** The whole handler of one of them, or of the first that could have been. */
  code: string[];
}

/** Letters on a line of the poster. */
const LONGEST = 50;
/** What is too long goes on after its `await`, or as what is between its braces. */
function broken(line: string): string[] {
  if (line.length <= LONGEST) return [line];
  const indent = " ".repeat(line.search(/\S/));
  const [, call, fields, end] = /^(.*\(\{) (.*) (\}\);)$/.exec(line) ?? [];
  if (line.includes("await ")) return [line.slice(0, line.indexOf("await ") + "await".length), ...broken(`${indent}  ${line.split("await ")[1]}`)];
  return call && fields && end ? [call, `${indent}  ${fields},`, `${indent}${end}`] : [line];
}

/** `runs` are the recorded ones: every machine that can be built has one, and it says how long it really took. */
export function whatTheyBuilt({ answered, indexers }: { answered: readonly string[]; indexers: number }, runs: Readonly<Record<string, RecordedRun>>): Built {
  const machines = CHAPTERS.flatMap((chapter) => {
    if (!chapter.question || !answered.includes(chapter.id)) return [];
    const spec = specFor(chapter, chapter.question.answer);
    const run = runs[spec.id];
    // One that follows the head never ends, so what counts is when it had caught up.
    const caughtUp = run?.frames.find(([, , , , status]) => status === "done" || status === "realtime");
    return run && caughtUp ? [{ chapter, spec, run, caughtUp }] : [];
  });
  const shown = [...machines.map(({ spec }) => spec), ...CHAPTERS.flatMap((chapter) => (chapter.question ? [specFor(chapter, chapter.question.answer)] : []))].find(({ measure }) => measure.kind === "count")!;
  return {
    count: machines.length,
    extra: Math.max(0, indexers - machines.length),
    counted: machines.toSorted((a, b) => FUNNIEST.indexOf(a.chapter.id) - FUNNIEST.indexOf(b.chapter.id)).map(({ chapter, spec, caughtUp: [, , , answer] }) => ({ answer: formatAnswer(answer, spec.measure.kind === "sum" ? spec.measure.decimals : 0), what: COUNTED[chapter.id]! })),
    blocks: machines.reduce((sum, { run, caughtUp: [, , block] }) => sum + block - run.startBlock + 1, 0),
    seconds: Math.ceil(machines.reduce((sum, { caughtUp: [elapsed] }) => sum + elapsed, 0) / 1000),
    code: generateIndexer(shown)["src/handlers/handlers.ts"].trimEnd().split("\n").slice(2).flatMap(broken),
  };
}
