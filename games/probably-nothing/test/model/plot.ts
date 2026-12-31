// The plot from the first word to the last, in the order in which somebody hears it who does what is asked and stops for nothing.
import { readFileSync } from "node:fs";
import { CHAPTERS, type ChapterId } from "../../shared/chapters.ts";
import type { RecordedRun } from "../../shared/recording.ts";
import { jobsFor } from "../../src/play/jobs/index.ts";
import type { Speaker } from "../../src/story/cast.ts";
import { fill, formatAnswer, voiceKey } from "../../src/story/lines.ts";
import { BUN_IS_BACK, JOB_LINES, type JobWords, YOU_HAVE_MET } from "../../src/story/job-lines.ts";
import { type PageId, PAGES } from "../../src/story/pages.ts";
import { BEHIND_THE_BARS, DARK_ROOM, DOOR, FIRST_CALL, type Line, MORNING, READ_YOU, type RideLines, STORY, SWITCHBOARD, VERDICT, WAKE } from "../../src/story/script.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";

export interface PlotLine {
  place: "room" | "ride" | "end" | "dark room" | "den";
  ride: RideId;
  /** Null where nobody rides. */
  hall: number | null;
  who: Speaker;
  text: string;
  /** With its voice. A line that hasn't been recorded yet is as long as its letters say. */
  seconds: number;
  /** Only whoever looks at a thing hears it. */
  isAside: boolean;
}

const read = <T>(path: string): T => JSON.parse(readFileSync(new URL(`../../public/${path}`, import.meta.url), "utf8"));
const voices = Object.assign({}, ...Object.values(read<Record<string, object>>("audio/voices.json"))) as Record<string, readonly [start: number, seconds: number]>;
/** Fitted to all recordings: 0.4 s off for GM-9, and 0.2 s for the Helpline. */
const PACE: Record<Speaker, { starts: number; letter: number; sentence: number }> = {
  gm9: { starts: 0.66, letter: 0.051, sentence: 0.23 },
  helpline: { starts: 0.57, letter: 0.052, sentence: 0.13 },
  robot: { starts: 0.57, letter: 0.052, sentence: 0.13 },
};
export function secondsOf([who, text]: Line): number {
  const { starts, letter, sentence } = PACE[who];
  return voices[voiceKey(who, text)]?.[1] ?? starts + text.length * letter + (text.match(/[.!?:](?= )/g) ?? []).length * sentence;
}
/** Somebody hears one of these, and nobody knows which. */
const longest = (lines: readonly Line[]): Line => lines.reduce((most, line) => (secondsOf(line) > secondsOf(most) ? line : most));

const runs = read<Record<string, RecordedRun>>("data/indexers.json");
/** What the machine finds out for whoever asks it the right thing, or `text` as it is where nobody asks. */
function filled(id: ChapterId, line: Line): Line {
  const question = CHAPTERS.find((chapter) => chapter.id === id)?.question;
  if (!question) return line;
  const { answer, measures } = question;
  const { measure } = measures[answer.measure]!;
  return fill(line, formatAnswer(runs[`${id}-${answer.contract}${answer.event}${answer.measure}`]!.frames.at(-1)![3], measure.kind === "sum" ? measure.decimals : 0));
}

/** What is heard of these, in this order. */
const IN_THE_DARK = ["lights", "wire", "unplugged", "caller", "lesson", "torn", "burnt", "choose", "refused"] as const satisfies readonly (keyof typeof DARK_ROOM)[];
const IN_THE_MORNING = ["room", "call", "way"] as const satisfies readonly (keyof typeof MORNING)[];
const IN_THE_DEN = ["itsNothing", "last", "reply", "real", "goodbye"] as const satisfies readonly (keyof typeof MORNING)[];
/** One of them, by the label that somebody hangs up. */
const IN_THE_VERDICT = ["nothing", "something"] as const satisfies readonly (keyof typeof VERDICT)[];
/** What somebody only hears who does something else than what is asked, or nothing at all. */
const ASIDE: readonly string[] = ["DARK_ROOM.nudges", "DARK_ROOM.typed", "DARK_ROOM.after", "MORNING.whistle", "MORNING.pullsIt", "MORNING.shallI", "MORNING.lampOnBoxes", "VERDICT.unsaid"];
/** Lines of the last two rooms that this book doesn't know. Whoever writes one says here when it is heard, or that it is an aside. */
export const unplaced = (): string[] =>
  [...Object.keys(DARK_ROOM).map((key) => `DARK_ROOM.${key}`), ...Object.keys(MORNING).map((key) => `MORNING.${key}`), ...Object.keys(VERDICT).map((key) => `VERDICT.${key}`)].filter((key) => !ASIDE.includes(key) && key !== "MORNING.ride" && ![...IN_THE_DARK.map((known) => `DARK_ROOM.${known}`), ...[...IN_THE_MORNING, ...IN_THE_DEN].map((known) => `MORNING.${known}`), ...IN_THE_VERDICT.map((known) => `VERDICT.${known}`)].includes(key));

/** A line about a kind of thing is for whoever looks at one. */
const isAside = ({ about }: RideLines): boolean => typeof about === "string" && about !== "scene" && about !== "lamp";
interface Told {
  hall: number;
  lines: readonly Line[];
  isAside: boolean;
}
/** The words of a job, before what is told in its hall. */
function jobOf(ride: RideId): Told[] {
  // The morning's job is the empty box, which has claimed its hall as a scene.
  const hall = jobsFor(ride)[0]?.().claims[1] ?? 5;
  return Object.entries<JobWords>(JOB_LINES).filter(([id]) => id.startsWith(`${ride}-`)).map(([, { why, slip, said }]) => ({
    hall,
    lines: [["gm9", why], ["gm9", slip.what], ...(said ? [said] : []), ...(ride === "locks" ? [YOU_HAVE_MET, BUN_IS_BACK] : []), ["gm9", PAGES[ride as PageId]!.so]],
    isAside: false,
  }));
}
export function plot(): PlotLine[] {
  const heard: PlotLine[] = [];
  const add = (place: PlotLine["place"], ride: RideId, lines: readonly Line[], hall: number | null = null, isAside = false) => {
    for (const line of lines) heard.push({ place, ride, hall, who: line[0], text: line[1], seconds: secondsOf(line), isAside });
  };
  add("room", "genesis", [...WAKE, ...FIRST_CALL.rings, ...FIRST_CALL.hello, ...FIRST_CALL.way]);
  for (const ride of RIDES) {
    if (ride === "morning") {
      for (const part of IN_THE_DARK) {
        add("dark room", ride, DARK_ROOM[part]);
        if (part === "caller") add("dark room", ride, Object.values(READ_YOU).map((lines) => longest(Object.values(lines))));
      }
      for (const part of IN_THE_MORNING) add("room", ride, MORNING[part]);
    } else {
      const { debrief, call, briefing, right } = STORY[ride];
      add("room", ride, [...debrief, ...call, ...briefing, ...right.map((line) => filled(ride, line))]);
    }
    const lines = ride === "morning" ? MORNING.ride : STORY[ride].ride;
    const told: Told[] = [...jobOf(ride), ...lines.map((entry) => ({ hall: entry.hall, lines: entry.lines, isAside: isAside(entry) }))];
    for (const { hall, lines, isAside } of told.sort((one, other) => one.hall - other.hall)) add("ride", ride, lines, hall, isAside);
    if (ride === "letters") add("end", ride, BEHIND_THE_BARS);
    if (ride === "head") add("end", ride, [...DOOR.shut, ...DOOR.open]);
    if (ride === "locks") add("end", ride, [...SWITCHBOARD.calling, ...SWITCHBOARD.answered]);
    if (ride === "morning") {
      for (const part of IN_THE_DEN) add("den", ride, MORNING[part]);
      add("den", ride, [longest(IN_THE_VERDICT.map((said) => VERDICT[said]))]);
    }
  }
  return heard;
}
/** Seconds of speech in all, for whoever stops for nothing. */
export const spokenIn = (lines: readonly PlotLine[]): number => lines.reduce((sum, { seconds, isAside }) => sum + (isAside ? 0 : seconds), 0);
