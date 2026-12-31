import type * as THREE from "three";
import type { Chapter } from "../../shared/chapters.ts";
import type { Target } from "../../shared/types.ts";
import { tagOf } from "../world/tag-label.ts";
import type { MaskId } from "../toys/masks.ts";
import { READ_YOU, WE_HAVE_LOOKED, type Line } from "./script.ts";

/**
 * What somebody did down there, kept in their own save and nowhere else. The Helpline reads it out in the dark, and then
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
  wrongs: number;
  /** The last wrong answer, and what the question was about. */
  wrong: { about: string; said: string } | null;
  /** What their hands did: ducks they pressed, toys they threw, how many of those hit a duck, and how often they tooted. */
  hands: { squeaks: number; throws: number; hits: number; toots: number };
  /** The label of what they looked at longest, once somebody has sold it. */
  sold: string | null;
}
export const nothingNoticed = (isWhole: boolean): Noticed => ({ isWhole, first: [], read: 0, longest: null, passed: 0, wrongs: 0, wrong: null, hands: { squeaks: 0, throws: 0, hits: 0, toots: 0 }, sold: null });
/** As it may be in a save from before anybody counted what hands do. */
type KeptNoticed = Omit<Noticed, "hands" | "sold"> & Partial<Pick<Noticed, "hands" | "sold">>;

const { hands: NO_HANDS } = nothingNoticed(false);
const isText = (value: unknown): boolean => typeof value === "string" && value.length < 200;
const isCount = (value: unknown): boolean => Number.isFinite(value) && (value as number) >= 0;
/** A save can be written by anybody with a text editor. */
export function isNoticed(value: unknown): value is KeptNoticed {
  const { isWhole, first, read, longest, passed, wrongs, wrong, hands = NO_HANDS, sold = null } = (value ?? {}) as Partial<Noticed>;
  return typeof isWhole === "boolean" && Array.isArray(first) && first.every(isText) && [read, passed, wrongs].every(isCount) && (longest === null || (isText(longest?.label) && isCount(longest?.seconds))) && (wrong === null || (isText(wrong?.about) && isText(wrong?.said))) && [hands?.squeaks, hands?.throws, hands?.hits, hands?.toots].every(isCount) && (sold === null || isText(sold));
}
/** With what an older save hasn't got yet. */
export const wholeNoticed = (kept: KeptNoticed): Noticed => ({ ...nothingNoticed(kept.isWhole), ...kept });

const FIRSTS = 3;
/** The lamp is on a thing in full from here. */
const FULLY_LIT = 0.45;
/** Halls ahead in which something can be lit. */
const AHEAD = 2;

interface Thing {
  data: Pick<Target, "tag" | "kind" | "label">;
  read: boolean;
  position: THREE.Vector3;
}
interface Ridden {
  hallIndex: number;
  /** The wagon stands for a job, or with its settings open, and the lamp is where nobody put it. */
  isStanding: boolean;
  isPaused: boolean;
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
        const tag = tagOf(thing.data);
        if (!thing.read || !tag) continue;
        if (!seen.has(thing)) {
          seen.add(thing);
          noticed.read++;
          if (noticed.first.length < FIRSTS && !noticed.first.includes(tag.title)) noticed.first.push(tag.title);
        }
        const share = ride.cart.lights(thing.position);
        if (share > light) [lit, light] = [thing, share];
      }
    }
    if (lit && !ride.isStanding && !ride.isPaused) this.stay(noticed, lit, dt);
    for (; this.hall < hallIndex; this.hall++) this.leave(noticed, tunnel.halls[this.hall]!.records);
  }
  private stay(noticed: Noticed, thing: Thing, dt: number): void {
    const { seconds } = this;
    const stayed = (seconds.get(thing) ?? 0) + dt;
    seconds.set(thing, stayed);
    if (stayed > (noticed.longest?.seconds ?? 0)) noticed.longest = { label: tagOf(thing.data)!.title, seconds: stayed };
  }
  private leave(noticed: Noticed, records: Thing[]): void {
    noticed.passed += records.filter(({ read, data }) => !read && tagOf(data)).length;
  }
}

/** What somebody asked for, when it wasn't what they were asked. */
export function wrongAnswer({ question }: Chapter, picks: { contract: number; event: number; measure: number }): NonNullable<Noticed["wrong"]> {
  const { contracts, measures, answer } = question!;
  const isOnlyMeasure = picks.contract === answer.contract && picks.event === answer.event;
  // What was asked is the last sentence, and the others are how it came to that.
  return { about: question!.question.split(/(?<=[.?!]) /).at(-1)!, said: isOnlyMeasure ? measures[picks.measure]!.label : contracts[picks.contract]!.events[picks.event]!.hint };
}

/** Something true about whoever is playing: the Helpline says the same words to everybody, and the paper says the rest. */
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

/** Three of them, for anybody at all. */
export function whatHelplineKnows({ noticed, read, completed, answered }: Player): Fact[] {
  const { first, longest, last } = READ_YOU;
  const hasRead = Math.max(read, noticed?.read ?? 0);
  const facts: Fact[] = [];
  if (hasRead === 0) facts.push({ said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] });
  else if (noticed?.isWhole && noticed.first.length > 0) facts.push({ said: first.listed, paper: noticed.first.map((label, i) => `${i + 1}. ${label}`) });
  else facts.push({ said: first.counted, paper: [`${many(hasRead, "THING")}.`, "I COUNTED TWICE."] });

  if (noticed?.longest && noticed.longest.seconds >= LONG) facts.push({ said: longest.listed, paper: [noticed.longest.label, `FOR ${many(Math.round(noticed.longest.seconds), "SECOND")}.`] });
  else if (noticed && noticed.read + noticed.passed > 0) facts.push({ said: longest.never, paper: ["YOUR LONGEST LOOK:", noticed.longest ? "UNDER TWO SECONDS." : "NONE."] });
  else if (hasRead === 0) facts.push({ said: longest.unseen, paper: [`RIDES TICKED OFF: ${completed.length}.`, "THINGS LIT: 0."] });
  else facts.push({ said: longest.older, paper: [`${many(completed.length, "RIDE")}.`, "SO MANY."] });

  if (noticed?.wrong) facts.push({ said: last.wrong, paper: [`ASKED: ${noticed.wrong.about}`, `YOU SAID: ${noticed.wrong.said}`, noticed.wrongs > 1 ? `WRONG ${noticed.wrongs} TIMES. I'M NOT CROSS.` : "NO."] });
  else if (answered.length === 0) facts.push({ said: last.silent, paper: ["QUESTIONS ANSWERED: 0."] });
  else if (noticed?.isWhole) facts.push({ said: last.right, paper: [`${many(answered.length, "ANSWER")}.`, "WRONG ONES: 0."] });
  else facts.push({ said: last.answered, paper: [`${many(answered.length, "ANSWER")} FROM YOU.`, "MY FAVOURITE."] });
  return facts;
}
/** The rides before its call about them. */
const NINE = 9;
/** Tags that somebody has to have come past before it may say how they look at things. */
const ENOUGH = 20;
/** Of those, how many are nearly everything. Whoever tries everything reads more than nine in ten, and whoever only does what is asked less than a third. */
const NEARLY_ALL = 0.75;
/** What it says on the telephone after nine rides: that it has been looking, and one thing that is true of whoever is playing. `worn` is a mask, or "me" for whoever would rather have none, or null for whoever hasn't been asked. */
export function helplineNoticed({ worn, noticed, completed }: Pick<Player, "noticed" | "completed"> & { worn: MaskId | null }): Line {
  const { onNineRides, onManyRides } = WE_HAVE_LOOKED;
  const [read, passed] = [noticed?.read ?? 0, noticed?.passed ?? 0];
  const reads = read + passed >= ENOUGH && read >= (read + passed) * NEARLY_ALL ? "reader" : "anybody";
  if (completed.length !== NINE) return onManyRides[reads];
  return onNineRides[worn === "me" ? "unmasked" : worn ? "masked" : reads];
}
/** A telephone call as it is for this player: where the Helpline says that it has looked, it says at whom. */
export const saidToYou = (call: readonly Line[], player: Parameters<typeof helplineNoticed>[0]): Line[] => call.map((line) => (line === WE_HAVE_LOOKED.onNineRides.anybody ? helplineNoticed(player) : line));
/** The last thing on the paper. It is true: see `Noticed`. */
export const NEVER_LEFT = ["THIS LIST IS IN YOUR BROWSER.", "IT WAS SENT TO NOBODY."];
