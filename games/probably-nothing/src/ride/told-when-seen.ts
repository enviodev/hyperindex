import type * as THREE from "three";
import { voiceKey } from "../story/lines.ts";
import type { Line, RideLines, SceneAbout } from "../story/script.ts";

/** Where what a line is about is now, for whoever rides: `lookedAt` is straight in front of their eyes, and at a `stop` the wagon stands before it. */
export type Sighting = { is: "ahead" | "past" } | { is: "lookedAt" | "stop"; at: THREE.Vector3 | null };
interface Now {
  /** Somebody speaks, or there is work to do. */
  isBusy: boolean;
  /** All that is said is about the last thing that somebody looked at, and gives way to the next at once. */
  isFreeForThings?: boolean;
  /** Whoever speaks of the last thing has got to the point of it. */
  isMostlySaid?: boolean;
  /** Somebody has only just stopped speaking. */
  isResting?: boolean;
  /** Whether it is looked at is only worked out if `isAsked`: it is dear, and most of the time nobody could speak anyway. */
  find: (about: RideLines["about"], hall: number, isAsked: boolean, lines: readonly Line[]) => Sighting;
}
/** Kept between visits: when each line was last said, in seconds of riding. */
export interface Told {
  data: { told: Record<string, number>; played: number };
  write(): void;
}
/**
 * Why something is said. `needed` is what the wagon waits for, `where` says where one is as a hall begins, and a `scene`
 * is told once the wagon stands before it. A `remark` is about a thing: nobody hears one who doesn't look at that.
 */
type Kind = "needed" | "where" | "scene" | "remark";
export interface Entry extends RideLines {
  kind: Kind;
}
interface Waiting extends Entry {
  lookedFor: number;
  /** It has been told since the wagon came to this stop. Whoever goes away and comes back hears it again. */
  isToldHere: boolean;
}

/** Seconds that somebody has to look at a thing before a word is said about it: less would be an eye that only passes. Whoever is still being told about the last thing has to mean it. */
const DWELL = { inTheQuiet: 0.2, whileTold: 0.5 };
/** A hand shakes: looking away takes back so many times as much as looking has given. */
const FORGETS = 2;
/** Seconds of riding before the same remark may be made again. */
const AGAIN_AFTER = 600;

/** The lines of a ride. Only the first and the last may say where one is: any other is about a thing, or isn't said. */
export const entriesOf = (lines: readonly RideLines[]): Entry[] =>
  lines.flatMap((entry, i): Entry[] => {
    if (entry.about === undefined) return i === 0 || i === lines.length - 1 ? [{ ...entry, kind: "where" }] : [];
    return [{ ...entry, kind: entry.about === "lamp" ? "needed" : entry.about === "scene" || typeof entry.about === "object" ? "scene" : "remark" }];
  });
const keyOf = (lines: readonly Line[]): string => voiceKey(...lines[0]!);
const wasSaid = ({ data }: Told, lines: readonly Line[]): boolean => keyOf(lines) in data.told;
/** A joke is one once in a game. `say` tells whether it could be said now, and this whether it was. */
export function sayOnlyOnce(told: Told, line: Line, say: (line: Line) => boolean): boolean {
  if (wasSaid(told, [line]) || !say(line)) return false;
  told.data.told[keyOf([line])] = told.data.played;
  told.write();
  return true;
}
const subjectOf = ({ hall, about }: RideLines): string => JSON.stringify([hall, about]);

/**
 * The one place where it is decided whether anybody speaks on the way, besides a job, an ending and what comes of a
 * temptation. A scene is told at its stop, once it is quiet, and to the end. After anything that was said it is quiet for a while. A remark is only made to somebody who looks straight at the thing, once in a
 * ride: nothing is ever queued. The newest look wins as soon as a sentence about the last thing is over, and of two remarks about one thing the one that was made longest ago.
 */
export class ToldWhenSeen {
  private waiting: Waiting[];
  /** The scene or the thing that was spoken of last. */
  private remark: { lines: readonly Line[]; at: THREE.Vector3 | null; entry: Waiting } | null = null;
  private readonly toldScenes = new Set<Waiting>();
  /** `isAboutThing`: it takes the place of what was said about the last thing, and gives way to the next. */
  private readonly say: (lines: Line[], isAboutThing: boolean) => void;
  private readonly told: Told;

  constructor(entries: readonly Entry[], { say, told }: { say: (lines: Line[], isAboutThing: boolean) => void; told: Told }) {
    this.waiting = entries.map((entry) => ({ ...entry, lookedFor: 0, isToldHere: false }));
    [this.say, this.told] = [say, told];
  }
  /** Something else that is there to be looked at. */
  add(entry: RideLines): void {
    this.waiting.push({ ...entry, kind: "remark", lookedFor: 0, isToldHere: false });
  }
  isRemark(line: Line | null): boolean {
    return line !== null && this.remark !== null && this.remark.lines.includes(line);
  }
  /** Where the thing is that somebody speaks of at this moment. */
  speaksOf(line: Line | null): THREE.Vector3 | null {
    return this.isRemark(line) ? this.remark!.at : null;
  }
  /** Somebody has gone straight to this hall. The scenes before it can still be gone back to. */
  skipTo(hall: number): void {
    this.waiting = this.waiting.filter((entry) => entry.kind === "scene" || entry.hall >= hall);
  }
  /** About what somebody has just touched or read: never into what is being said, not again for as long as any other remark, and not if the story is still to say it. */
  answer(lines: Line[], { isBusy, onlyEver = false }: { isBusy: boolean; onlyEver?: boolean }): void {
    if (isBusy || this.untoldScenes.some((scene) => scene.lines[0] === lines[0]) || (onlyEver ? wasSaid(this.told, lines) : !this.mayBeSaid({ lines }))) return;
    this.tell(lines, true);
  }
  /** The scenes that have never been told on this ride. */
  get untoldScenes(): readonly (RideLines & { about: SceneAbout })[] {
    return this.waiting.filter((entry): entry is Waiting & { about: SceneAbout } => entry.kind === "scene" && !this.toldScenes.has(entry));
  }

  update(dt: number, { isBusy, isFreeForThings = false, isMostlySaid = false, isResting = false, find }: Now): void {
    const isQuiet = !isBusy && !isResting;
    const mayTell = isQuiet || isFreeForThings;
    const ready: { entry: Waiting; at: THREE.Vector3 | null }[] = [];
    for (const entry of [...this.waiting]) {
      const isRemark = entry.kind === "remark";
      const seen = find(entry.about, entry.hall, !isRemark || mayTell, entry.lines);
      if (entry.kind === "scene") {
        if (seen.is !== "stop") entry.isToldHere = false;
        else if (!entry.isToldHere && isQuiet) ready.push({ entry, at: seen.at });
        continue;
      }
      if (seen.is === "past" || (isRemark && !this.mayBeSaid(entry))) {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        continue;
      }
      if (isRemark ? !mayTell : !isQuiet) entry.lookedFor = 0;
      else entry.lookedFor = seen.is === "lookedAt" ? entry.lookedFor + dt : Math.max(0, entry.lookedFor - dt * FORGETS);
      if (seen.is !== "lookedAt" || (isRemark ? !mayTell || entry.lookedFor < (isBusy ? DWELL.whileTold : DWELL.inTheQuiet) : !isQuiet)) continue;
      ready.push({ entry, at: seen.at });
    }
    const [first] = ready.sort((one, other) => Number(other.entry.kind === "where") - Number(one.entry.kind === "where") || one.entry.lookedFor - other.entry.lookedFor || this.saidAt(one.entry) - this.saidAt(other.entry));
    if (!first) return;
    const { entry, at } = first;
    if (entry.kind === "scene") {
      entry.isToldHere = true;
      this.toldScenes.add(entry);
    } else {
      const subject = entry.kind === "remark" ? subjectOf(entry) : null;
      this.waiting = this.waiting.filter((other) => other !== entry && subjectOf(other) !== subject);
    }
    if (isBusy && !isMostlySaid) this.takeBack();
    if (entry.kind === "scene" || entry.kind === "remark") this.remark = { lines: entry.lines, at, entry };
    this.tell(entry.lines, entry.kind === "remark");
  }
  private saidAt({ lines }: Pick<RideLines, "lines">): number {
    return this.told.data.told[keyOf(lines)] ?? -AGAIN_AFTER;
  }
  private mayBeSaid(entry: Pick<RideLines, "lines">): boolean {
    return this.told.data.played - this.saidAt(entry) >= AGAIN_AFTER;
  }
  /** Something else is said before the last remark has got to its point. It may be made again. */
  private takeBack(): void {
    const { entry } = this.remark ?? {};
    if (entry?.kind !== "remark") return;
    delete this.told.data.told[keyOf(entry.lines)];
    this.waiting.push({ ...entry, lookedFor: 0 });
  }
  private tell(lines: Line[], isAboutThing: boolean): void {
    this.told.data.told[keyOf(lines)] = this.told.data.played;
    this.told.write();
    this.say(lines, isAboutThing);
  }
}
