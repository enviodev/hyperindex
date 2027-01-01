import { JOB_LINES } from "../../src/story/job-lines.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import type { Recording } from "./recording.ts";

/** The share of a scene that has to be seen, and in how many looks in a row, one a second. */
export const SEEN_ENOUGH = 0.75;
export const SEES_FOR = 3;

/** Something that a judge won't let through. */
export interface Fault {
  ride: string;
  hall: number;
  second: number;
  thing: string;
  /** In the unit of the judge's limit. */
  number: number;
}
export interface Judge {
  /** What went wrong where it finds something. */
  says: string;
  limit: number;
  unit: string;
  /** Where the limit comes from. */
  because: string;
  /** How much there was to judge: with nothing to look at anything is good. */
  counts(recording: Recording): number;
  judge(recording: Recording): Fault[];
}

/** What there is to do, by why it has to be done: he says one right after the other. */
const ASKED_AFTER = new Map(Object.values<{ why: string; slip: { what: string } }>(JOB_LINES).map(({ why, slip }) => [why, slip.what]));

const A_SECOND = 30;
/** Seconds of a recorded line that nobody misses. The last word is over before the recording is. */
const BREATH_AT_ITS_END = 0.25;
/** A wagon that brakes as hard as it may isn't over its limit, though a speed that is written down is a hair off. */
const HAIR = 1e-3;
/** Seconds of one voice in another that are only the pictures not falling on the words. */
const HARDLY_TOGETHER = 0.05;
const least = (values: readonly number[]): number => values.reduce((a, b) => Math.min(a, b), Infinity);
const most = (values: readonly number[]): number => values.reduce((a, b) => Math.max(a, b), -Infinity);
const round = (value: number) => Math.round(value * 1000) / 1000;

const faultAt = (recording: Recording, picture: number, thing: string, number: number): Fault => ({ ride: recording.ride, hall: recording.channels.hall[picture] ?? 0, second: round(recording.channels.second[picture] ?? 0), thing, number: round(number) });
const pictureAt = ({ channels: { second } }: Recording, at: number): number => {
  const picture = second.findIndex((one) => one >= at - 1e-3);
  return picture < 0 ? second.length - 1 : picture;
};
/** One fault for each time in one go that a number is over the limit, with the worst of it. */
function runs(recording: Recording, limit: number, thing: string, numberAt: (picture: number) => number): Fault[] {
  const faults: Fault[] = [];
  let on: Fault | null = null;
  for (let picture = 1; picture < recording.pictures; picture++) {
    const number = numberAt(picture);
    if (!(number > limit * (1 + HAIR))) on = null;
    else if (!on) faults.push((on = faultAt(recording, picture, thing, number)));
    else on.number = Math.max(on.number, round(number));
  }
  return faults;
}
/** The highest rate at which something goes up and down by at least so much, in times a second, and in which picture. NaN is where nobody sees it. */
function swings(levels: Float32Array, atLeast: number): { rate: number; picture: number } {
  let worst = { rate: 0, picture: 0 };
  let way = 0;
  let [low, high] = [{ level: Infinity, picture: 0 }, { level: -Infinity, picture: 0 }];
  let last: { up: number | null; down: number | null } = { up: null, down: null };
  const turned = (kind: "up" | "down", picture: number) => {
    const before = last[kind];
    last[kind] = picture;
    if (before !== null && A_SECOND / (picture - before) > worst.rate) worst = { rate: A_SECOND / (picture - before), picture };
  };
  for (const [picture, level] of levels.entries()) {
    if (Number.isNaN(level)) {
      [way, low, high, last] = [0, { level: Infinity, picture }, { level: -Infinity, picture }, { up: null, down: null }];
      continue;
    }
    if (level > high.level) high = { level, picture };
    if (level < low.level) low = { level, picture };
    if (way >= 0 && level < high.level - atLeast) {
      if (way > 0) turned("up", high.picture);
      [way, low] = [-1, { level, picture }];
    } else if (way <= 0 && level > low.level + atLeast) {
      if (way < 0) turned("down", low.picture);
      [way, high] = [1, { level, picture }];
    }
  }
  return worst;
}
const linesOf = ({ lines }: Recording) => lines.map((line) => ({ ...line, to: Math.min(line.stoppedAt ?? Infinity, line.from + line.seconds) }));

const isAround = (values: Float32Array, picture: number): boolean => values[picture] === 1 || values[picture - 1] === 1 || values[picture + 1] === 1;
/** Whether the ride itself has taken hold of the view or the hands then: a fall, a visit, a board or a page before the eyes. */
const happens = ({ channels }: Recording, picture: number): boolean => isAround(channels.happens, picture) || isAround(channels.falls, picture);
/** Seconds after a touch in which what a job says is the answer to it. */
const ANSWERS_WITHIN = 2.5;
/** Whether somebody had hold of something then, or had only just let go of it. */
const isHeldAt = (recording: Recording, second: number): boolean => recording.channels.isHeld.subarray(pictureAt(recording, second - ANSWERS_WITHIN), pictureAt(recording, second) + 1).includes(1);
/** Seconds in which a view that a hand has just moved may still come to rest. */
const COMES_TO_REST = 1;

const define = <Id extends string>(judges: Record<Id, Judge>) => judges;
/** Everything that a ride has to be on its own, whatever it is about. Each limit is the player's, and a judge without its three trials in ./faults.ts doesn't compile. */
export const JUDGES = define({
  "no-jolt": {
    says: "The wagon changes its speed with a jolt",
    limit: 1.2,
    unit: "m/s2",
    because: "A tram brakes with 1.2, and whoever stands in it needs no strap. Only when a wheel comes off it may jolt.",
    counts: ({ pictures }) => pictures,
    judge: (recording) => runs(recording, 1.2, "wagon", (picture) => (isAround(recording.channels.falls, picture) ? 0 : Math.abs(recording.channels.speed[picture]! - recording.channels.speed[picture - 1]!) * A_SECOND)),
  },
  "no-lurch": {
    says: "The view turns by itself, faster than a head does",
    limit: 1,
    unit: "times what is calm",
    because: "21 degrees a second to a side are what src/ride/driving.ts keeps to in a bend, and up or down it is 6: that is what makes people sick first.",
    counts: ({ pictures }) => pictures,
    judge: (recording) => {
      const { yaw, pitch, isDown, pointed } = recording.channels;
      let movedAt = -Infinity;
      const turns = (picture: number): number => {
        const aside = Math.abs(((yaw[picture]! - yaw[picture - 1]! + 540) % 360) - 180) * A_SECOND;
        return Math.max(aside / 21, (Math.abs(pitch[picture]! - pitch[picture - 1]!) * A_SECOND) / 6);
      };
      return runs(recording, 1, "view", (picture) => {
        if (isDown[picture] === 1 || pointed[picture]! > 1e-4) movedAt = picture;
        if (picture - movedAt < COMES_TO_REST * A_SECOND || happens(recording, picture)) return 0;
        // With less motion a view is cut to where it goes: all of it from one picture to the next, and nothing before or after.
        if (recording.isStill && !(turns(picture - 1) > 1) && !(turns(picture + 1) > 1)) return 0;
        return turns(picture);
      });
    },
  },
  "looks-ahead": {
    says: "The view looks away from the line while the wagon rolls, and nobody has turned it",
    limit: 0.4,
    unit: "s",
    because: "Whoever is driven backwards feels sick, and sees nothing of what comes. 75 degrees to a side is a scene that one rides past.",
    counts: ({ pictures }) => pictures,
    judge: (recording) => {
      const { aside, speed, second, isDown, pointed } = recording.channels;
      let since = 0;
      return runs(recording, 0.4, "view", (picture) => {
        if (!(aside[picture]! > 75) || Math.abs(speed[picture]!) < 0.3 || isDown[picture] === 1 || pointed[picture]! > 1e-4 || happens(recording, picture)) since = picture;
        return second[picture]! - second[since]!;
      });
    },
  },
  "story-unbroken": {
    says: "A line of the story is cut off",
    limit: BREATH_AT_ITS_END,
    unit: "s",
    because: "Whoever misses a sentence of the story doesn't get it again.",
    counts: ({ lines }) => lines.filter(({ kind }) => kind === "story").length,
    judge: (recording) => recording.lines.flatMap(({ kind, text, from, seconds, stoppedAt }) => {
      const missing = stoppedAt === null ? 0 : from + seconds - stoppedAt;
      return kind === "story" && missing > BREATH_AT_ITS_END + 1e-3 ? [faultAt(recording, pictureAt(recording, stoppedAt!), text, missing)] : [];
    }),
  },
  quiet: {
    says: "Somebody speaks up unasked though it has only just gone quiet",
    limit: 3.5,
    unit: "s",
    because: "A story needs somewhere to sink in, and src/story/talk.ts rests for as long. A job may go on after 1.5 s of its own words, and answers at once whoever has just touched something, or has done what it is about while it was still being said.",
    counts: ({ lines }) => lines.length,
    judge: (recording) => linesOf(recording).flatMap(({ kind, piece, text, from }, i, lines) => {
      const before = lines[i - 1];
      const began = before && lines.find((line) => line.piece === before.piece)!.from;
      // On a visit they talk to each other.
      if (!before || kind === "remark" || before.piece === piece || happens(recording, pictureAt(recording, from))) return [];
      const isAnswer = kind === "other" && (recording.touched.some(({ second }) => second <= from && from - second < ANSWERS_WITHIN) || isHeldAt(recording, from) || (before.kind === "other" && recording.touched.some(({ owner, second }) => owner === null && second >= began! && second <= before.to)));
      const rest = kind === "other" && before.kind === "other" ? 1.5 : 3.5;
      return !isAnswer && from - before.to < rest - 1 / A_SECOND ? [faultAt(recording, pictureAt(recording, from), text, from - before.to)] : [];
    }),
  },
  "one-voice": {
    says: "Two speak at the same time",
    limit: 0,
    unit: "s",
    because: "Nobody understands two.",
    counts: ({ lines }) => lines.length,
    judge: (recording) => linesOf(recording).flatMap(({ text, from }, i, lines) => {
      const together = most([0, ...lines.slice(0, i).map(({ to }) => to - from)]);
      return together > HARDLY_TOGETHER ? [faultAt(recording, pictureAt(recording, from), text, together)] : [];
    }),
  },
  "calm-lamps": {
    says: "The light flickers where somebody sits",
    limit: 1,
    unit: "times a second",
    because: "WCAG 2.3.1 allows three flashes a second, and LOOK_LIMITS.flashes is our own rule.",
    counts: ({ glows }) => glows.filter(({ kind }) => kind === "lamp").length,
    judge: (recording) => {
      const { rate, picture } = swings(recording.channels.wavers, 0.1);
      return rate > 1 + 1e-6 ? [faultAt(recording, picture, "all lamps together", rate)] : [];
    },
  },
  "calm-light": {
    says: "Something that shines goes up and down too fast",
    limit: 1,
    unit: "times a second",
    because: "A lamp, a shade or a lit face that crosses a fifth of its range more often draws every eye to it.",
    counts: ({ glows }) => glows.length,
    judge: (recording) => recording.glows.flatMap(({ name, levels }) => {
      const { rate, picture } = swings(levels, most([...levels].filter((level) => !Number.isNaN(level))) / 5);
      return rate > 1 + 1e-6 ? [faultAt(recording, picture, name, rate)] : [];
    }),
  },
  "nothing-left": {
    says: "It is still there when the ride is over",
    limit: 0,
    unit: "things",
    because: "Twelve rides are one evening, and a phone throws the page out once its memory is full.",
    counts: () => 1,
    judge: (recording) => (recording.left.length > 0 ? [faultAt(recording, recording.pictures - 1, [...new Set(recording.left)].join(", "), recording.left.length)] : []),
  },
  "always-something": {
    says: "Nothing is lit, said or on its way",
    limit: 10,
    unit: "s",
    because: "test/whole/story.ts gives somebody ten seconds before they don't know what to do.",
    counts: ({ pictures }) => pictures,
    judge: (recording) => {
      const { lit, line, speed, second, isHeld } = recording.channels;
      let since = 0;
      return runs(recording, 10, "nothing", (picture) => {
        if (lit[picture]! > 0 || isHeld[picture] === 1 || line[picture]! >= 0 || Math.abs(speed[picture]!) > 0.05 || happens(recording, picture)) since = picture;
        return second[picture]! - second[since]!;
      });
    },
  },
  "asked-in-time": {
    says: "He tells somebody to do what they have just done",
    limit: 0,
    unit: "steps done since he began to say why",
    because: "Whoever is quick has done the first thing before he gets to it. Told to do it again, they think that it didn't count.",
    counts: ({ lines }) => lines.filter(({ text }) => ASKED_AFTER.has(text)).length,
    judge: (recording) => recording.lines.flatMap(({ text, from }, i) => {
      const why = recording.lines[i - 1];
      if (!why || ASKED_AFTER.get(why.text) !== text) return [];
      const stepAt = (second: number) => recording.channels.step[pictureAt(recording, second)]!;
      const done = stepAt(from) - stepAt(why.from);
      return done === 0 ? [] : [faultAt(recording, pictureAt(recording, from), text, Math.abs(done))];
    }),
  },
  payoff: {
    says: "It makes a sound and nothing is seen of it, or no key does it",
    limit: 1,
    unit: "s until it shows",
    because: "Half of all phones are silent, some people can't hear, and some have no pointer.",
    counts: ({ touched, missed }) => touched.filter(({ owner }) => owner !== null).length + missed.length,
    judge: (recording) => [
      ...recording.touched.flatMap(({ id, owner, second, sounds, showsAfter }) => (owner !== null && sounds.length > 0 && (showsAfter ?? Infinity) > 1 ? [faultAt(recording, pictureAt(recording, second), `${id} (${sounds.toSorted().join(", ")})`, showsAfter ?? 99)] : [])),
      ...recording.missed.map(({ id, second }) => faultAt(recording, pictureAt(recording, second), `${id}, with the keys`, 99)),
    ],
  },
  "less-motion": {
    says: "It moves though somebody has asked for less motion",
    limit: 1,
    unit: "times what is still",
    because: "2 cm or 3 degrees from one picture to the next are what an eye at arm's length still follows without a start.",
    counts: ({ isStill, pictures }) => (isStill ? pictures : 0),
    judge: (recording) => {
      const worst = new Map<string, Fault>();
      for (const { thing, second, hall, metres, degrees } of recording.moved) {
        const number = Math.max(metres / 0.02, degrees / 3);
        if (number > 1 + 1e-3 && number > (worst.get(thing)?.number ?? 0)) worst.set(thing, { ride: recording.ride, hall, second: round(second), thing, number: round(number) });
      }
      return [...worst.values()];
    },
  },
  covered: {
    says: "Nobody sees what is being told of",
    limit: SEEN_ENOUGH,
    unit: "of it seen for 2 s",
    because: "A scene that is told of behind a pillar is a joke without its point. The wagon may hide what LOOK_LIMITS.behindWagon says.",
    counts: ({ tellings }) => tellings?.length ?? 0,
    judge: (recording) => (recording.tellings ?? []).flatMap(({ thing, looks }) => {
      // Of any looks in a row that are long enough, the one that shows least.
      const seen = most(looks.map((_, i) => (i + SEES_FOR <= looks.length ? least(looks.slice(i, i + SEES_FOR).map((look) => look.seen)) : 0)));
      const byWagon = least(looks.map((look) => look.byWagon));
      const isCovered = seen < SEEN_ENOUGH - 1e-6, isBehind = byWagon > LOOK_LIMITS.behindWagon[recording.screen === "phone" ? "touch" : "mouse"] + 1e-6;
      return isCovered || isBehind ? [faultAt(recording, pictureAt(recording, looks[0]!.second), isCovered ? thing : `${thing}, behind the wagon`, isCovered ? seen : 1 - byWagon)] : [];
    }),
  },
  costs: {
    says: "There is too much to draw at once",
    limit: 1,
    unit: "times what LOOK_LIMITS.costs allows",
    because: "A phone gets hot. Shadows and what is see-through come on top in a browser, so whoever is over it here is over it there.",
    counts: () => 1,
    judge: (recording) => {
      const { costs } = recording;
      const allowed = LOOK_LIMITS.costs[recording.screen === "phone" ? "touch" : "mouse"];
      return (["drawCalls", "triangles"] as const).flatMap((what) => (costs[what] > allowed[what] ? [faultAt(recording, 0, what, costs[what] / allowed[what])] : []));
    },
  },
});
export type JudgeId = keyof typeof JUDGES;
export const JUDGE_IDS = Object.keys(JUDGES) as JudgeId[];
