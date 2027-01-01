import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { RideId } from "../../src/together/rides.ts";
import { type Fault, JUDGE_IDS, type JudgeId, JUDGES } from "./judges.ts";
import { type Recorder, type Recording, recordRide } from "./recording.ts";
import { PICTURE, type World } from "./world.ts";

/** `JUDGED=write` writes down what there is now: for whoever has made it better, or has more to judge. `all` tells what was known, too, and `quick` looks at no pictures. */
const HOW = process.env["JUDGED"];
/** Everybody that each ride is played by. */
export const PLAYINGS = {
  "by mouse": { player: "does it", screen: "computer", isLookedAt: true },
  "by touch": { player: "does it", screen: "phone", isLookedAt: true },
  "only looks": { player: "only looks", screen: "computer" },
  "tries everything with keys and less motion": { player: "tries everything", screen: "computer", isStill: true, isByKeys: true },
} as const satisfies Record<string, Partial<Recorder>>;
type PlayingId = keyof typeof PLAYINGS;
/** Whoever tries everything takes the longest, and goes by chance, so ./rides-judged-by-whoever-tries-everything.late.ts has them. */
const PLANNED = ["by mouse", "by touch", "only looks"] as const satisfies PlayingId[];
/** Seconds that a ride may take each of them, and that they may stand at one step of a job: whoever only looks has it done for them. */
const LONGEST: Record<PlayingId, { ride: number; stand: number }> = {
  "by mouse": { ride: 110, stand: 12 }, "by touch": { ride: 110, stand: 12 }, "only looks": { ride: 150, stand: 40 }, "tries everything with keys and less motion": { ride: 240, stand: 16 },
};
/** The ride home has no job, and ends with a visit that takes two minutes. */
const VISIT = 120;
function neverEnds(name: PlayingId, { ride, isOver, pictures, jobs, longestStand }: Recording): string[] {
  const { ride: longest, stand } = LONGEST[name];
  const seconds = Math.round(pictures * PICTURE);
  return [
    ...(!isOver ? ["it never came to its end"] : seconds > longest + (ride === "morning" ? VISIT : 0) ? [`it took ${seconds} s`] : []),
    ...(longestStand.seconds > stand ? [`the wagon stood for ${longestStand.seconds} s at "${longestStand.at}"`] : []),
    ...(jobs.length === 0 && ride !== "morning" ? ["no job was finished"] : []),
    ...(name === "only looks" ? [] : jobs.filter(({ byHand }) => !byHand).map(({ job }) => `"${job}" was done for them`)),
  ];
}

interface Known {
  times: number;
  worst: number;
}
/** How much there was to judge, and what was wrong on the day that this was written and somebody has to mend yet. */
interface Judged {
  counts: Partial<Record<JudgeId, number>>;
  /** By where it was and what: `hall 3: the wagon`. */
  known: Partial<Record<JudgeId, Record<string, Known>>>;
}
type Written = Partial<Record<string, Partial<Record<PlayingId, Judged>>>>;
const FILE = new URL("./judged.json", import.meta.url);
const read = (): Written => (existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as Written) : {});
/** Of what there was to judge last time, how much there has to be at least. Some judge each picture, and a ride may well get shorter. */
const STILL_THERE = { things: 0.98, pictures: 0.75 };
const JUDGE_PICTURES = new Set<JudgeId>(["no-jolt", "no-lurch", "always-something", "less-motion"]);
/** A known fault isn't worse for a hundredth. */
const NO_WORSE = 1.02;
/** Whoever tries everything does other things after any change, and finds one fault more or less by chance, somewhere else. */
const isByChance = (name: PlayingId): boolean => PLAYINGS[name].player === "tries everything";
/** Here nothing is by chance: each of these takes a part of the story or of the game away from somebody. */
const NEVER_BY_CHANCE = new Set<JudgeId>(["story-unbroken", "always-something", "payoff", "covered", "looks-ahead"]);
/** Judges for which less is worse. */
const LESS_IS_WORSE = new Set<JudgeId>(["quiet", "covered"]);

const placeOf = ({ hall, thing }: Fault): string => `hall ${hall}: ${thing}`;
function judge(recording: Recording, isFirst: boolean): { now: Judged; faults: Record<string, Fault[]> } {
  const now: Judged = { counts: {}, known: {} };
  const faults: Record<string, Fault[]> = {};
  for (const id of JUDGE_IDS) {
    // The first ride of a kind keeps things for good.
    if (isFirst && id === "nothing-left") continue;
    const { counts, judge } = JUDGES[id];
    const count = counts(recording);
    if (count === 0) continue;
    now.counts[id] = count;
    const found = judge(recording);
    if (found.length === 0) continue;
    faults[id] = found;
    const known: Record<string, Known> = {};
    for (const fault of found) {
      const before = known[placeOf(fault)];
      known[placeOf(fault)] = { times: (before?.times ?? 0) + 1, worst: before ? (LESS_IS_WORSE.has(id) ? Math.min : Math.max)(before.worst, fault.number) : fault.number };
    }
    now.known[id] = known;
  }
  return { now, faults };
}
function worse(name: PlayingId, before: Judged | undefined, { now, faults }: ReturnType<typeof judge>): string[] {
  return JUDGE_IDS.flatMap((id) => {
    const [had, has] = [before?.counts[id] ?? 0, now.counts[id] ?? 0];
    const skipped = has < had * STILL_THERE[JUDGE_PICTURES.has(id) || isByChance(name) ? "pictures" : "things"] && !(HOW === "quick" && id === "covered") ? [`${id}: there were ${had} things to judge, and now there are ${has}`] : [];
    const found = Object.entries(now.known[id] ?? {});
    const known = (HOW === "all" ? null : before?.known[id]) ?? {};
    const timesOf = (all: readonly Known[]) => all.reduce((sum, { times }) => sum + times, 0);
    if (isByChance(name) && HOW !== "all" && !NEVER_BY_CHANCE.has(id) && timesOf(found.map(([, one]) => one)) <= timesOf(Object.values(known)) + 1) return skipped;
    const isNew = ([place, { times, worst }]: [string, Known]): boolean => {
      const was = known[place];
      return !was || times > was.times || (LESS_IS_WORSE.has(id) ? worst * NO_WORSE < was.worst : worst > was.worst * NO_WORSE);
    };
    const anew = new Set(found.filter(isNew).map(([place]) => place));
    if (anew.size === 0) return skipped;
    const { says, limit, unit } = JUDGES[id];
    const all = faults[id]!.filter((fault) => anew.has(placeOf(fault))).map(({ hall, second, thing, number }) => `  hall ${hall}, second ${second}: ${thing}, ${number}`);
    return [...skipped, [`${id}: ${says} (${limit} ${unit}). New, or worse than it was:`, ...all].join("\n")];
  });
}

/** Rides each of these for each of them, and hands what was written down to all judges. */
export function judgeRides(opening: Promise<World>, rides: readonly RideId[], players: readonly PlayingId[] = PLANNED): void {
  test.each(rides)(`the ride %s ends for whoever plays ${players.join(", ")}, and no judge finds anything new in it`, async (id) => {
    const world = await opening;
    const written = read()[id] ?? {};
    const wrong: Record<string, string[]> = {};
    const now: Partial<Record<PlayingId, Judged>> = {};
    for (const name of players) {
      const playing = PLAYINGS[name];
      const recording = await recordRide(world, { ...playing, ride: id, ...(HOW === "quick" && { isLookedAt: false }) });
      const judged = judge(recording, name === "by mouse");
      now[name] = judged.now;
      const found = [...neverEnds(name, recording), ...worse(name, written[name], judged)];
      if (found.length > 0) wrong[name] = found;
    }
    // Whoever has made something worse on purpose, or has mended something, writes it down: JUDGED=write.
    if (HOW === "write") writeFileSync(FILE, `${JSON.stringify({ ...read(), [id]: { ...read()[id], ...now } }, null, 2)}\n`);
    else expect(wrong).toEqual({});
  });
}
