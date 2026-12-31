// How long somebody is talked to: as recorded, or, for a line without a recording, as long as the game leaves its words up.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import type { RecordedRun } from "../shared/recording.ts";
import { fill, formatAnswer, voiceKey } from "../src/story/lines.ts";
import { BARKS, BEHIND_THE_BARS, DARK_ROOM, DOOR, FIRST_CALL, type Line, LOOK, MORNING, READ_YOU, STORY, SWITCHBOARD, VERDICT, WAKE, WE_HAVE_LOOKED, WHO_CALLED } from "../src/story/script.ts";
import { PAUSE_SECONDS } from "../src/story/talk.ts";

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../public/${path}`, import.meta.url), "utf8"));
const recorded = Object.assign({}, ...Object.values(read<Record<string, object>>("audio/voices.json"))) as Record<string, [start: number, length: number]>;
const runs = read<Record<string, RecordedRun>>("data/indexers.json");

const seconds = (lines: readonly Line[]) =>
  lines.reduce((sum, [who, text]) => sum + (recorded[voiceKey(who, text)]?.[1] ?? 1 + text.length * 0.055) + PAUSE_SECONDS, 0);

/** How long somebody may be talked to before there is something to do. */
const ONE_STRETCH = 20;
/** Coming home and the question together, with only a ringing telephone between them. */
const HOME_AND_QUESTION = 30;

const rides = CHAPTERS.map(({ id }) => id).filter((id) => id !== "dyor");
const comingHome = rides.map((id) => ({ id, home: STORY[id].debrief, call: STORY[id].call, question: STORY[id].briefing }));

/** What is found out from the right machine, with its number in it: numbers take long to say. */
const found = CHAPTERS.map(({ id, question }) => {
  const { answer, measures } = question ?? {};
  const measure = answer && measures?.[answer.measure]?.measure;
  const raw = answer ? runs[`${id}-${answer.contract}${answer.event}${answer.measure}`]!.frames.at(-1)![3] : "0";
  return [`${id} right`, STORY[id].right.map((line) => fill(line, formatAnswer(raw, measure?.kind === "sum" ? measure.decimals : 0)))] as const;
});

const { ride: morningRide, ...morning } = MORNING;
const darkRoom = { ...DARK_ROOM, nudges: [] };
const named = (place: string, parts: Record<string, readonly Line[]>) => Object.entries(parts).map(([part, lines]) => [`${place} ${part}`, lines] as const);
const stretches: (readonly [string, readonly Line[]])[] = [
  ...named("call", { wake: WAKE, ...FIRST_CALL }),
  ...comingHome.flatMap(({ id, home, call, question }) => named(id, { home, call, question })),
  ...found,
  ...CHAPTERS.flatMap(({ id }) => STORY[id].ride.map(({ hall, lines }) => [`${id} hall ${hall}`, lines] as const)),
  ...named("ends of lines", { BEHIND_THE_BARS, SWITCHBOARD: [...SWITCHBOARD.calling, ...SWITCHBOARD.answered] }),
  ...named("door", DOOR),
  ...named("dark room", darkRoom),
  ...named("morning", morning),
  ...morningRide.map(({ hall, lines }) => [`morning hall ${hall}`, lines] as const),
];

test("nobody is talked to for long before there is something to do", () => {
  const tooLong = stretches.flatMap(([where, lines]) => (seconds(lines) > ONE_STRETCH ? [`${where}: ${seconds(lines).toFixed(1)}`] : []));
  expect(tooLong).toEqual([]);
});

test("coming home and being asked the next question take half a minute at most", () => {
  const tooLong = comingHome.flatMap(({ id, home, call, question }) => {
    const both = seconds([...home, ...call, ...question]);
    return both > HOME_AND_QUESTION ? [`${id}: ${both.toFixed(1)}`] : [];
  });
  expect(tooLong).toEqual([]);
});

/** What a stranger has to be told to follow it, and what only the old story needed them to know. */
test("the plot can be followed: two speakers, the words are asked for in the first minute, and nothing speaks of what was taken out", () => {
  const said = JSON.stringify({ WAKE, FIRST_CALL, STORY, DOOR, BEHIND_THE_BARS, SWITCHBOARD, WE_HAVE_LOOKED, WHO_CALLED, LOOK, BARKS, DARK_ROOM, READ_YOU, MORNING, VERDICT });
  expect({
    speakers: [...new Set([...said.matchAll(/\["([a-z0-9]+)","/g)].map(([, who]) => who))].sort(),
    asksAtOnce: FIRST_CALL.hello.filter(([, text]) => /secret words/.test(text)).length,
    old: said.match(/hundred years|2140|Quorum|limiter|granny|\bplates?\b|spike/gi),
    ends: MORNING.goodbye.at(-1),
  }).toEqual({ speakers: ["gm9", "helpline"], asksAtOnce: 1, old: null, ends: ["gm9", "So, was it nothing?"] });
});
