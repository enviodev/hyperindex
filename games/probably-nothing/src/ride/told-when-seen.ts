import type * as THREE from "three";
import { voiceKey } from "../story/lines.ts";
import type { Line, RideLines } from "../story/script.ts";

/** Where what a line is about is now, for whoever rides: `lookedAt` is straight in front of their eyes, and `past` never comes back. */
export type Sighting = { is: "ahead" | "past" } | { is: "lookedAt"; at: THREE.Vector3 | null };
interface Now {
  /** Somebody speaks, or there is work to do. */
  isBusy: boolean;
  /** Whether it is looked at is only worked out if `isAsked`: it is dear, and most of the time nobody could speak anyway. */
  find: (about: RideLines["about"], hall: number, isAsked: boolean) => Sighting;
}
/** Kept between visits: when each line was last said, in seconds of riding. */
export interface Told {
  data: { told: Record<string, number>; played: number };
  write(): void;
}
/**
 * Why something is said. `needed` is what the wagon waits for, `where` says where one is as a hall begins, and a
 * `remark` is about a thing: nobody hears one who doesn't look at that.
 */
type Kind = "needed" | "where" | "remark";
export interface Entry extends RideLines {
  kind: Kind;
}
interface Waiting extends Entry {
  lookedFor: number;
}

/** Seconds that somebody has to look at a thing before a word is said about it. */
const DWELL = 0.5;
/** Seconds of quiet before a remark: after another one, and after anything else, which mustn't cost somebody the scene they look at. */
const QUIET = { afterRemark: 6, afterAnything: 1 };
/** A hand shakes: looking away takes back so many times as much as looking has given. */
const FORGETS = 2;
/** Seconds of riding before the same remark may be made again. */
const AGAIN_AFTER = 600;

/** The lines of a ride. Only the first and the last may say where one is: any other is about a thing, or isn't said. */
export const entriesOf = (lines: readonly RideLines[]): Entry[] =>
  lines.flatMap((entry, i): Entry[] => {
    if (entry.about === undefined) return i === 0 || i === lines.length - 1 ? [{ ...entry, kind: "where" }] : [];
    return [{ ...entry, kind: entry.about === "lamp" ? "needed" : "remark" }];
  });
const keyOf = (lines: readonly Line[]): string => voiceKey(...lines[0]!);
const subjectOf = ({ hall, about }: RideLines): string => JSON.stringify([hall, about]);

/**
 * The one place where it is decided whether anybody speaks on the way, besides a job, an ending and what comes of a
 * temptation. A remark is only made to somebody who looks straight at the thing, once in a ride, and is dropped when
 * the thing is past: nothing is ever queued. The newest look wins, and of two remarks about one thing the one that was
 * made longest ago.
 */
export class ToldWhenSeen {
  private waiting: Waiting[];
  private quietFor = Infinity;
  private sinceRemark = Infinity;
  private isRemarking = false;
  private remark: { lines: readonly Line[]; at: THREE.Vector3 | null } | null = null;
  private readonly answered = new Set<string>();
  /** `givesWay`: it stops at the end of a sentence for anything else that is to be said. */
  private readonly say: (lines: Line[], givesWay: boolean) => void;
  private readonly told: Told;

  constructor(entries: readonly Entry[], { say, told }: { say: (lines: Line[], givesWay: boolean) => void; told: Told }) {
    this.waiting = entries.map((entry) => ({ ...entry, lookedFor: 0 }));
    [this.say, this.told] = [say, told];
  }
  /** Something else that is there to be looked at. */
  add(entry: RideLines): void {
    this.waiting.push({ ...entry, kind: "remark", lookedFor: 0 });
  }
  isRemark(line: Line | null): boolean {
    return line !== null && this.remark !== null && this.remark.lines.includes(line);
  }
  /** Where the thing is that somebody speaks of at this moment. */
  speaksOf(line: Line | null): THREE.Vector3 | null {
    return this.isRemark(line) ? this.remark!.at : null;
  }
  /** Somebody has gone straight to this hall. */
  skipTo(hall: number): void {
    this.waiting = this.waiting.filter((entry) => entry.hall >= hall);
  }
  /** About what somebody has just touched or read: once in a ride, and never into what is being said. */
  answer(lines: Line[], { isBusy, onlyEver = false }: { isBusy: boolean; onlyEver?: boolean }): void {
    const key = keyOf(lines);
    if (isBusy || this.answered.has(key) || (onlyEver && key in this.told.data.told)) return;
    this.answered.add(key);
    this.tell(lines, false);
  }

  update(dt: number, { isBusy, find }: Now): void {
    if (!isBusy && this.quietFor === 0) this.isRemarking = false;
    this.quietFor = isBusy ? 0 : this.quietFor + dt;
    this.sinceRemark = isBusy && this.isRemarking ? 0 : this.sinceRemark + dt;
    const quietLeft = Math.max(QUIET.afterRemark - this.sinceRemark, QUIET.afterAnything - this.quietFor);
    const mayRemarkSoon = !isBusy && quietLeft < DWELL;
    const ready: { entry: Waiting; at: THREE.Vector3 | null }[] = [];
    for (const entry of [...this.waiting]) {
      const isRemark = entry.kind === "remark";
      const seen = find(entry.about, entry.hall, !isRemark || mayRemarkSoon);
      if (seen.is === "past" || (isRemark && !this.mayBeSaid(entry))) {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        continue;
      }
      if (isBusy) entry.lookedFor = 0;
      else entry.lookedFor = seen.is === "lookedAt" ? entry.lookedFor + dt : Math.max(0, entry.lookedFor - dt * FORGETS);
      if (isBusy || seen.is !== "lookedAt" || (isRemark && (entry.lookedFor < DWELL || quietLeft > 0))) continue;
      ready.push({ entry, at: seen.at });
    }
    const [first] = ready.sort((one, other) => one.entry.lookedFor - other.entry.lookedFor || this.saidAt(one.entry) - this.saidAt(other.entry));
    if (!first) return;
    const { entry, at } = first;
    const subject = entry.kind === "remark" ? subjectOf(entry) : null;
    this.waiting = this.waiting.filter((other) => other !== entry && subjectOf(other) !== subject);
    if (entry.kind === "remark") {
      this.remark = { lines: entry.lines, at };
      this.isRemarking = true;
      this.sinceRemark = 0;
    }
    this.tell(entry.lines, entry.kind === "remark");
  }
  private saidAt({ lines }: RideLines): number {
    return this.told.data.told[keyOf(lines)] ?? -AGAIN_AFTER;
  }
  private mayBeSaid(entry: RideLines): boolean {
    return this.told.data.played - this.saidAt(entry) >= AGAIN_AFTER;
  }
  private tell(lines: Line[], givesWay: boolean): void {
    this.told.data.told[keyOf(lines)] = this.told.data.played;
    this.told.write();
    this.say(lines, givesWay);
  }
}
