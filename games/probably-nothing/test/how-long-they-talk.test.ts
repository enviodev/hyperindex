// How long somebody is talked to: as recorded, or, for a line without a recording, as long as the game leaves its words up.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import type { RecordedRun } from "../shared/recording.ts";
import { TEMPTED } from "../src/story/collapse-lines.ts";
import { fill, formatAnswer, voiceKey } from "../src/story/lines.ts";
import { grownUpWord, PAGES, type PageId } from "../src/story/pages.ts";
import { BARKS, DOOR, FIRST_CALL, FIRST_SLIP, FORK, type Line, LOOK, MORNING, NONCE_ZERO, STORY, WAKE } from "../src/story/script.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8"));
const recorded = Object.assign({}, ...Object.values(read<Record<string, object>>("audio/voices.json"))) as Record<string, [start: number, length: number]>;
const runs = read<Record<string, RecordedRun>>("data/indexers.json");

const BETWEEN_LINES = 0.28;
const seconds = (lines: readonly Line[]) =>
  lines.reduce((sum, [who, text]) => sum + (recorded[voiceKey(who, text)]?.[1] ?? 1 + text.length * 0.055) + BETWEEN_LINES, 0);

/** How long somebody may be talked to before there is something to do. */
const ONE_STRETCH = 20;
/** Coming home and the question together, with only a ringing telephone between them. */
const HOME_AND_QUESTION = 30;

const rides = CHAPTERS.map(({ id }) => id).filter((id) => id !== "dyor");
const comingHome = rides.map((id, i) => {
  const page = rides[i - 1] as PageId | undefined;
  const home = [...(page && PAGES[page] ? [grownUpWord(page)] : []), ...(id === "dao" ? FIRST_SLIP : []), ...STORY[id].debrief, ...(id === "kitties" ? [TEMPTED.rubber.offer] : [])];
  return { id, home, question: STORY[id].briefing };
});

/** What is found out from the right machine, with its number in it: numbers take long to say. */
const found = CHAPTERS.map(({ id, question }) => {
  const { answer, measures } = question ?? {};
  const measure = answer && measures?.[answer.measure]?.measure;
  const raw = answer ? runs[`${id}-${answer.contract}${answer.event}${answer.measure}`]!.frames.at(-1)![3] : "0";
  return [`${id} right`, STORY[id].right.map((line) => fill(line, formatAnswer(raw, measure?.kind === "sum" ? measure.decimals : 0)))] as const;
});

/** What comes after `sent` and the ride is told on the last hall, and is counted there. */
const { room, call, vote, lift, gingerbread, card, letter, sent } = MORNING;
const morning = { room, call, vote, lift, gingerbread, card, letter, sent };
const darkRoom = { ...NONCE_ZERO, nudges: [] };
const named = (place: string, parts: Record<string, readonly Line[]>) => Object.entries(parts).map(([part, lines]) => [`${place} ${part}`, lines] as const);
const stretches: (readonly [string, readonly Line[]])[] = [
  ...named("call", { wake: WAKE, ...FIRST_CALL }),
  ...comingHome.flatMap(({ id, home, question }) => named(id, { home, question })),
  ...found,
  ...CHAPTERS.flatMap(({ id }) => STORY[id].ride.map(({ hall, lines }) => [`${id} hall ${hall}`, lines] as const)),
  ...named("fork", FORK),
  ...named("door", DOOR),
  ...named("dark room", darkRoom),
  ...named("morning", morning),
  ...MORNING.ride.map(({ hall, lines }) => [`morning hall ${hall}`, lines] as const),
];

test("nobody is talked to for long before there is something to do", () => {
  const tooLong = stretches.flatMap(([where, lines]) => (seconds(lines) > ONE_STRETCH ? [`${where}: ${seconds(lines).toFixed(1)}`] : []));
  expect(tooLong).toEqual([]);
});

test("coming home and being asked the next question take half a minute at most", () => {
  const tooLong = comingHome.flatMap(({ id, home, question }) => {
    const both = seconds([...home, ...question]);
    return both > HOME_AND_QUESTION ? [`${id}: ${both.toFixed(1)}`] : [];
  });
  expect(tooLong).toEqual([]);
});

test("what pays off late is said early only once", () => {
  const said = JSON.stringify({ WAKE, FIRST_CALL, FIRST_SLIP, STORY, FORK, DOOR, LOOK, BARKS, darkRoom, morning, ride: MORNING.ride });
  expect({ hundredYears: said.match(/hundred years/g)?.length, tuesday: said.match(/Tuesday/g)?.length }).toEqual({ hundredYears: 2, tuesday: 2 });
});
