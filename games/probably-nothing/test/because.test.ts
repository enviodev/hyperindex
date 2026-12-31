// The plot can be told in one breath: each ride begins with something that came before it, and nothing is said twice.
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { isRideOfStory } from "../src/together/last-time.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { JOB_LINES, type JobWords } from "../src/story/job-lines.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { PAGES } from "../src/story/pages.ts";
import { linesIn, voiceKey } from "../src/story/lines.ts";
import * as script from "../src/story/script.ts";
import { BARKS, DARK_ROOM, ENVELOPES, MORNING, PRETEND, type RideLines, STORY, VERDICT, WAKE } from "../src/story/script.ts";
import { paperOnly } from "./paper-only.ts";

beforeAll(paperOnly);
afterAll(() => vi.unstubAllGlobals());

const ridden = (ride: RideId): readonly RideLines[] => (ride === "morning" ? MORNING.ride : STORY[ride].ride);
/** What GM-9 and the Helpline say before a ride and until its first hall is told of. */
const opening = (ride: RideId): string[] => {
  const before = isRideOfStory(ride) ? [STORY[ride].debrief, STORY[ride].call, STORY[ride].briefing] : [];
  return [...before.flat(), ...ridden(ride)[0]!.lines].map(([, text]) => text);
};
/** All that is said on a ride, in the order of its halls. */
function toldOn(ride: RideId): string[] {
  const jobs = jobsFor(ride).map((make) => make()).flatMap(({ id, claims }) => {
    const { why, slip, said } = (JOB_LINES as Record<string, JobWords>)[id]!;
    return [{ hall: claims[1], texts: [why, slip.what, ...(said ? [said[1]] : []), PAGES[ride]!.so] }];
  });
  const envelope = isRideOfStory(ride) ? ENVELOPES[ride] : undefined;
  return [...ridden(ride).map(({ hall, lines }) => ({ hall, texts: lines.map(([, text]) => text) })), ...jobs, ...(envelope ? [{ hall: envelope.hall, texts: [envelope.line[1]] }] : [])].sort((one, other) => one.hall - other.hall).flatMap(({ texts }) => texts);
}
const before = (ride: RideId): string[] => [
  ...WAKE.map(([, text]) => text),
  ...RIDES.slice(0, RIDES.indexOf(ride)).flatMap((earlier) => [...opening(earlier), ...toldOn(earlier)]),
  ...(RIDES.indexOf(ride) > RIDES.indexOf("head") ? DARK_ROOM.caller.map(([, text]) => text) : []),
];

/** The word that each ride takes up from what was said before it, or that says where we are on the way. */
const JOINED_BY: Record<Exclude<RideId, "genesis">, { word: string } | { onTheWay: string }> = {
  dao: { word: "notebook" }, kitties: { word: "notebook" }, defi: { word: "notebook" }, jpegs: { word: "coin" }, peg: { word: "coin" }, merge: { word: "computers" },
  halt: { onTheWay: "a look back" }, weekend: { word: "coin" }, letters: { word: "notebook" }, head: { onTheWay: "one stop left" }, locks: { word: "lock" }, morning: { onTheWay: "rode past" },
};
test("every ride after the first begins with something that was there before it", () => {
  const loose = Object.entries(JOINED_BY).filter(([ride, joint]) => {
    const said = opening(ride as RideId).join(" ").toLowerCase();
    return "word" in joint ? !(said.includes(joint.word) && before(ride as RideId).join(" ").toLowerCase().includes(joint.word)) : !said.includes(joint.onTheWay);
  });
  expect(loose.map(([ride]) => ride)).toEqual([]);
});

/** What a stranger has to have been told by the time that the wagon rolls: who does what, or what it is worth. */
const TOLD_AT_ONCE: Partial<Record<RideId, RegExp>> = { kitties: /everybody buys/i, defi: /people put money in/i, peg: /always a dollar/i, merge: /computers guess a number/i };
test("an opening says what people do, and no job begins as if somebody had spoken before it", () => {
  expect({
    withoutIt: Object.entries(TOLD_AT_ONCE).filter(([ride, fact]) => !fact.test(opening(ride as RideId).join(" "))).map(([ride]) => ride),
    halfASentence: Object.values(JOB_LINES as Record<string, JobWords>).map(({ why }) => why).filter((why) => /^(?:But|And|So)\b/.test(why)),
  }).toEqual({ withoutIt: [], halfASentence: [] });
});

const DAYS = ["Friday", "Saturday", "Sunday", "Monday"];
const twice = (said: readonly string[]) => said.filter((one, i) => said.indexOf(one) !== i);
test("no year and no day of the week is said twice on a ride, and the days come in their order", () => {
  const wrong = RIDES.flatMap((ride) => {
    const text = [...opening(ride).slice(0, -ridden(ride)[0]!.lines.length), ...toldOn(ride)].join(" ");
    const [years, days] = [text.match(/\b20\d\d\b/g) ?? [], text.match(new RegExp(DAYS.join("|"), "g")) ?? []];
    const inOrder = [...days].sort((one, other) => DAYS.indexOf(one) - DAYS.indexOf(other));
    return [...twice(years), ...twice(days), ...(days.join() === inOrder.join() ? [] : [days.join()])].map((what) => `${ride}: ${what}`);
  });
  expect(wrong).toEqual([]);
});
test("time only goes back where somebody says so", () => {
  let latest = 0;
  const jumps = RIDES.flatMap((ride) => [...opening(ride), ...toldOn(ride)]).filter((text) => {
    const year = Number(/\b20\d\d\b/.exec(text)?.[0] ?? latest);
    const isBefore = year < latest;
    latest = Math.max(latest, year);
    return isBefore && !/\bback\b|rode past/.test(text);
  });
  expect(jumps).toEqual([]);
});

/** Written and recorded before there is a place for it, and who brings that. */
const WRITTEN_AHEAD: Partial<Record<keyof typeof BARKS, string>> = { gap: "src/ride/extras/past-the-sun.ts" };
test("whatever GM-9 says to what somebody does can come up", () => {
  const sources = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".ts")).map((path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")).join("\n");
  const unheard = Object.keys(BARKS).filter((key) => !new RegExp(`BARKS(?:\\.${key}\\b|\\["${key}"\\])`).test(sources));
  expect(unheard.filter((key) => !(key in WRITTEN_AHEAD))).toEqual([]);
});

const MOST = { sentences: 2, words: 12, why: 14, so: 18 };
/** A date, a number, a greeting or a cry, said before the rest. */
const FIRST_OF_ALL = /^(?:\{answer\}\. |(?:\w+,? ){0,2}\d{4}\. |(?:Friday|Sunday|Monday)\. |Hello! |Behind you! )/;
const wordsIn = (text: string) => text.split(/\s+/).length;
test("what the story says is short enough to be followed", () => {
  const tooLong = linesIn(Object.values(script)).map(([, text]) => text).filter((text) => {
    const sentences = text.replace(FIRST_OF_ALL, "").split(/(?<=[.?!])\s+/);
    return sentences.length > MOST.sentences || sentences.some((sentence) => wordsIn(sentence) > MOST.words);
  });
  const jobs = Object.values(JOB_LINES as Record<string, JobWords>).filter(({ why }) => wordsIn(why) > MOST.why).map(({ why }) => why);
  expect([...tooLong, ...jobs, ...Object.values(PAGES).map(({ so }) => so).filter((so) => wordsIn(so) > MOST.so)]).toEqual([]);
});

test("what is only pretended is owned up to at the end, both answers are worth the same, and nobody is blamed", () => {
  const { nothing, something } = VERDICT;
  const seconds = Object.assign({}, ...Object.values(JSON.parse(readFileSync(new URL("../public/audio/voices.json", import.meta.url), "utf8")) as Record<string, object>)) as Record<string, [number, number]>;
  const [one, other] = [nothing, something].map(([who, text]) => seconds[voiceKey(who, text)]![1]);
  const texts = JSON.stringify([STORY, DARK_ROOM, MORNING, VERDICT, BARKS]);
  expect({ pretended: PRETEND.length, ownsUp: /computer yet/.test(MORNING.real[0]![1]), words: [nothing, something].map(([, text]) => wordsIn(text)), isAsLong: Math.abs(one! - other!) <= 0.5, blames: texts.match(/you shouldn't|I told you|your fault|"You told/g) }).toEqual({ pretended: 1, ownsUp: true, words: [5, 5], isAsLong: true, blames: null });
});

test("no note says what is behind the door before the door is open", () => {
  const early = RIDES.slice(0, RIDES.indexOf("head") + 1).filter(isRideOfStory).flatMap((ride) => RIDE_NOTES[ride]).filter(({ note: { title, text } }) => /quantum/i.test(title + text));
  expect(early).toEqual([]);
});
