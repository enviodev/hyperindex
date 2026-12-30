// Whatever is said about the real world can be looked up: where it is written stands beside it, word for word, with the day on which somebody read it there.
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { CARDS } from "../src/collapse/cards.ts";
import { JOB_LINES, type JobWords } from "../src/story/job-lines.ts";
import { PAGES } from "../src/story/pages.ts";
import { DARK_ROOM, DOOR, ENVELOPES, FIRST_CALL, MORNING, NO_OLD_LOCKS, STORY, WAKE, type Line } from "../src/story/script.ts";

const linesOf = (value: unknown): string[] => (!Array.isArray(value) ? (typeof value === "object" && value !== null ? Object.values(value).flatMap(linesOf) : []) : value.length === 2 && ["gm9", "helpline"].includes(value[0]) ? [(value as unknown as Line)[1]] : value.flatMap(linesOf));
const { nudges: _, ...darkRoom } = DARK_ROOM;
/** Each text, and the file that it is written in. */
const SAID: Record<string, readonly string[]> = {
  "src/story/script.ts": linesOf([WAKE, FIRST_CALL, STORY, ENVELOPES, darkRoom, DOOR, NO_OLD_LOCKS, MORNING]),
  "src/story/job-lines.ts": Object.values<JobWords>(JOB_LINES).flatMap(({ why, said }) => [why, ...(said ? [said[1]] : [])]),
  "src/story/pages.ts": Object.values(PAGES).flatMap(({ so, fact }) => [so, fact]),
  "src/collapse/cards.ts": CARDS.map(({ really }) => really),
};
const IS_CLAIM = /\d|\b(?:eleven|thirteen|(?:four|fif|six|seven|eigh|nine)teen|twenty|(?:thir|for|fif|six|seven|eigh|nine)ty|hundreds?|thousands?|millions?|billions?|a (?:half|third|quarter) of|ever|most|dearest|first|nobody has built)\b/i;
/** These sound like one, and say nothing about the world. */
const NO_CLAIMS = [/^Hello! I'm GM-9\./, /^\{answer\}/, /^Shall I go first\?$/, /^It has paid twice\./, /^The very first/];
/** Where it is written, or the boxes and the recording that it was counted in. */
const SOURCE = /"[^"]{12,}" https:\/\/\S+ \(read \d{1,2} [A-Z][a-z]+ 20\d\d\)/;
const COUNTED = /\b\d{1,3}(?:,\d{3})+\b/;
const RECORDING = /\b[\w-]+\.json\b/g;
/** Lines above a text, comments or not, in which its source may stand: a page is that long. */
const ABOVE = { "src/story/pages.ts": 9 } as Record<string, number>;

const claims = Object.entries(SAID).flatMap(([file, texts]) => {
  const written = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").split("\n");
  return texts.filter((text) => IS_CLAIM.test(text) && !NO_CLAIMS.some((sounds) => sounds.test(text))).map((text) => {
    const at = written.findIndex((line) => line.includes(JSON.stringify(text).slice(1, -1)) || line.includes(text));
    const comments = written.slice(Math.max(0, at - (ABOVE[file] ?? 6)), at).filter((line) => /^\s*\/\//.test(line));
    // Another text between them has it for itself, except on a page, where they are one thing.
    const own = ABOVE[file] ? comments : comments.slice(comments.length - [...written.slice(0, at)].reverse().findIndex((line) => !/^\s*\/\//.test(line)));
    return { file, text, isWritten: at >= 0, source: own.join("\n") };
  });
});

test("every number, year and superlative has its source beside it, with the sentence and the day, or names the recording it was counted in", () => {
  const isThere = (name: string) => existsSync(new URL(`../public/data/${name}`, import.meta.url));
  const without = claims.filter(({ isWritten, source }) => !isWritten || !(SOURCE.test(source) || COUNTED.test(source) || (source.match(RECORDING) ?? []).some(isThere)));
  expect({ howMany: claims.length > 40, without: without.map(({ file, text }) => `${file}: ${text}`) }).toEqual({ howMany: true, without: [] });
});
