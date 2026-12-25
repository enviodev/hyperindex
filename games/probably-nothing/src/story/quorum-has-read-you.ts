import type * as THREE from "three";
import type { Chapter } from "../../shared/chapters.ts";
import type { TargetKind } from "../../shared/types.ts";
import { TAG_WORDS } from "./notes.ts";
import { READ_YOU, type Line } from "./script.ts";

/**
 * What somebody did down there, kept in their own save and nowhere else. Quorum reads it out in the dark, and then
 * they tear it up, and it really is gone.
 */
export interface Noticed {
  /** It has been kept since before their first ride, so it can say "first" and "never". */
  isWhole: boolean;
  /** The first things they lit, in order, with no name twice. */
  first: string[];
  read: number;
  longest: { label: string; seconds: number } | null;
  passed: number;
  passedLast: string | null;
  wrongs: number;
  /** The last wrong answer, and what the question was about. */
  wrong: { about: string; said: string } | null;
}
export const nothingNoticed = (isWhole: boolean): Noticed => ({ isWhole, first: [], read: 0, longest: null, passed: 0, passedLast: null, wrongs: 0, wrong: null });

const isText = (value: unknown): boolean => typeof value === "string" && value.length < 200;
const isCount = (value: unknown): boolean => Number.isFinite(value) && (value as number) >= 0;
/** A save can be written by anybody with a text editor. */
export function isNoticed(value: unknown): value is Noticed {
  const { isWhole, first, read, longest, passed, passedLast, wrongs, wrong } = (value ?? {}) as Partial<Noticed>;
  return typeof isWhole === "boolean" && Array.isArray(first) && first.every(isText) && [read, passed, wrongs].every(isCount) && (passedLast === null || isText(passedLast))
    && (longest === null || (isText(longest?.label) && isCount(longest?.seconds))) && (wrong === null || (isText(wrong?.about) && isText(wrong?.said)));
}

const FIRSTS = 3;
/** Every hall is full of these, so none of them says anything about anybody. */
const DULL: TargetKind[] = ["reward", "failed"];
/** The lamp is on a thing in full from here. */
const FULLY_LIT = 0.45;
/** Halls ahead in which something can be lit. */
const AHEAD = 2;

interface Thing {
  data: { kind: TargetKind; label: string };
  read: boolean;
  position: THREE.Vector3;
}
/** For somebody who doesn't know the words: what sort of thing it is, and how much of it or which one. */
export function plainName({ kind, label }: Thing["data"]): string {
  const which = /#\d[\d,]*|\d[\d,.]* [A-Z]{3,}/.exec(label)?.[0];
  return `${kind === "reward" ? "Wages for making a block" : TAG_WORDS[kind]}${which ? `, ${which}` : ""}`;
}
interface Ridden {
  hallIndex: number;
  /** The wagon stands for a job, or with its brake on, and the lamp is where nobody put it. */
  isStanding: boolean;
  braked: boolean;
  tunnel: { halls: { records: Thing[] }[] };
  cart: { lights(point: THREE.Vector3): number };
}
/** Looks over somebody's shoulder for the length of one ride. */
export class Noticing {
  /** Whoever keeps it. A save puts another one in its place each time that it is written. */
  private readonly kept: { noticed: Noticed | null };
  private readonly ride: Ridden;
  private readonly seen = new Set<Thing>();
  private readonly seconds = new Map<Thing, number>();
  private hall: number;
  constructor(kept: { noticed: Noticed | null }, ride: Ridden) {
    this.kept = kept;
    this.ride = ride;
    this.hall = ride.hallIndex;
  }
  update(dt: number): void {
    const { ride, seen } = this;
    const { noticed } = this.kept;
    if (!noticed) return;
    const { hallIndex, tunnel } = ride;
    let [lit, light]: [Thing | null, number] = [null, FULLY_LIT];
    for (const { records } of tunnel.halls.slice(this.hall, hallIndex + AHEAD + 1)) {
      for (const thing of records) {
        if (!thing.read) continue;
        if (!seen.has(thing)) {
          seen.add(thing);
          noticed.read++;
          const name = plainName(thing.data);
          if (noticed.first.length < FIRSTS && !noticed.first.includes(name)) noticed.first.push(name);
        }
        const share = ride.cart.lights(thing.position);
        if (share > light) [lit, light] = [thing, share];
      }
    }
    if (lit && !ride.isStanding && !ride.braked) this.stay(noticed, lit, dt);
    for (; this.hall < hallIndex; this.hall++) this.leave(noticed, tunnel.halls[this.hall]!.records);
  }
  private stay(noticed: Noticed, thing: Thing, dt: number): void {
    const { seconds } = this;
    const stayed = (seconds.get(thing) ?? 0) + dt;
    seconds.set(thing, stayed);
    if (stayed > (noticed.longest?.seconds ?? 0)) noticed.longest = { label: plainName(thing.data), seconds: stayed };
  }
  private leave(noticed: Noticed, records: Thing[]): void {
    const passed = records.filter(({ read }) => !read);
    noticed.passed += passed.length;
    const last = passed.findLast(({ data }) => !DULL.includes(data.kind));
    if (last) noticed.passedLast = plainName(last.data);
  }
}

/** What somebody asked for, when it wasn't what they were asked. */
export function wrongAnswer({ question }: Chapter, picks: { contract: number; event: number; measure: number }): NonNullable<Noticed["wrong"]> {
  const { contracts, measures, answer } = question!;
  const isOnlyMeasure = picks.contract === answer.contract && picks.event === answer.event;
  // What was asked is the last sentence, and the others are how it came to that.
  return { about: question!.question.split(/(?<=[.?!]) /).at(-1)!, said: isOnlyMeasure ? measures[picks.measure]!.label : contracts[picks.contract]!.events[picks.event]!.hint };
}

/** Something true about whoever is playing: Quorum says the same words to everybody, and the paper says the rest. */
export interface Fact {
  said: Line;
  paper: string[];
}
interface Player {
  /** Null for somebody whose save is older than this. */
  noticed: Noticed | null;
  read: number;
  completed: readonly string[];
  answered: readonly string[];
}
/** Seconds from which a look counts as a long one. */
const LONG = 1.5;
const many = (count: number, thing: string) => `${count.toLocaleString("en-US")} ${thing}${count === 1 ? "" : "S"}`;

/** Three or four of them, for anybody at all. */
export function whatQuorumKnows({ noticed, read, completed, answered }: Player): Fact[] {
  const { first, longest, passed, last } = READ_YOU;
  const hasRead = Math.max(read, noticed?.read ?? 0);
  const facts: Fact[] = [];
  if (hasRead === 0) facts.push({ said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] });
  else if (noticed?.isWhole && noticed.first.length > 0) facts.push({ said: first.listed, paper: noticed.first.map((label, i) => `${i + 1}. ${label}`) });
  else facts.push({ said: first.counted, paper: [`${many(hasRead, "THING")}.`, "I COUNTED TWICE."] });

  if (noticed?.longest && noticed.longest.seconds >= LONG) facts.push({ said: longest.listed, paper: [noticed.longest.label, `FOR ${many(Math.round(noticed.longest.seconds), "SECOND")}.`] });
  else if (noticed && noticed.read + noticed.passed > 0) facts.push({ said: longest.never, paper: ["YOUR LONGEST LOOK:", noticed.longest ? "UNDER TWO SECONDS." : "NONE."] });
  else if (hasRead === 0) facts.push({ said: longest.unseen, paper: [`RIDES TICKED OFF: ${completed.length}.`, "THINGS LIT: 0."] });
  else facts.push({ said: longest.older, paper: [`${many(completed.length, "RIDE")}.`, "NOBODY MADE YOU."] });

  if (noticed && noticed.passed > 0) facts.push({ said: passed.some, paper: [`${many(noticed.passed, "THING")}.`, ...(noticed.passedLast ? [`ONE WAS: ${noticed.passedLast}`] : ["ALL OF THEM WERE SOMEBODY'S."])] });
  else if (noticed?.isWhole && noticed.read > 0) facts.push({ said: passed.none, paper: ["THINGS MISSED: 0.", "YOU MAY BLINK."] });

  if (noticed?.wrong) facts.push({ said: last.wrong, paper: [`ASKED: ${noticed.wrong.about}`, `YOU SAID: ${noticed.wrong.said}`, noticed.wrongs > 1 ? `WRONG ${noticed.wrongs} TIMES. I'M NOT CROSS.` : "NO."] });
  else if (answered.length === 0) facts.push({ said: last.silent, paper: ["QUESTIONS ANSWERED: 0."] });
  else if (noticed?.isWhole) facts.push({ said: last.right, paper: [`${many(answered.length, "ANSWER")}.`, "WRONG ONES: 0."] });
  else facts.push({ said: last.answered, paper: [`${many(answered.length, "ANSWER")} FROM YOU.`, "VOTES FROM ANYBODY: 0."] });
  return facts;
}
/** The last thing on the paper. It is true: see `Noticed`. */
export const NEVER_LEFT = ["THIS LIST IS IN YOUR BROWSER.", "IT WAS SENT TO NOBODY."];
