import type * as THREE from "three";
import { voiceKey } from "../story/lines.ts";
import type { Line, RideLines } from "../story/script.ts";

/** Where what a line is about is now, for whoever rides: `lookedAt` is right in front of them, and `past` never comes back. */
export type Sighting = { is: "ahead" | "past" } | { is: "lookedAt"; at: THREE.Vector3 | null };
interface Now {
  /** Somebody speaks, or there is work to do. */
  isBusy: boolean;
  find: (about: RideLines["about"], hall: number) => Sighting;
}
/** Kept between visits: when each line was last said, in seconds of riding. */
export interface Told {
  data: { told: Record<string, number>; played: number };
  write(): void;
}

/** Seconds that somebody has to look at a thing before a word is said about it, and of quiet between two remarks. */
const DWELL = 0.5;
const QUIET = 6;
/** Seconds of riding before the same thing may be said again. */
const AGAIN_AFTER = 600;

interface Waiting extends RideLines {
  lookedFor: number;
}
const keyOf = (lines: readonly Line[]): string => voiceKey(...lines[0]!);
/** Whether this may be said now, for all that was said before. */
export const mayTell = ({ data }: Told, lines: readonly Line[]): boolean => data.played - (data.told[keyOf(lines)] ?? -Infinity) >= AGAIN_AFTER;
export function rememberTold(told: Told, lines: readonly Line[]): void {
  told.data.told[keyOf(lines)] = told.data.played;
  told.write();
}

/**
 * What GM-9 has to say on a ride. A line about a thing is only said to somebody who looks at it, once, and is dropped
 * when the thing is past: nothing is ever queued. Where two things could be spoken of, the newest look wins.
 */
export class ToldWhenSeen {
  private waiting: Waiting[];
  private quietFor = Infinity;
  /** What is spoken of now. */
  private spokenOf: { lines: readonly Line[]; at: THREE.Vector3 | null } | null = null;
  private readonly say: (lines: Line[]) => void;
  private readonly told: Told;

  constructor(lines: readonly RideLines[], { say, told }: { say: (lines: Line[]) => void; told: Told }) {
    this.waiting = lines.map((entry) => ({ ...entry, lookedFor: 0 }));
    [this.say, this.told] = [say, told];
  }
  /** Where the thing is that somebody speaks of at this moment. */
  speaksOf(line: Line | null): THREE.Vector3 | null {
    return line && this.spokenOf?.lines.includes(line) ? this.spokenOf.at : null;
  }
  /** Somebody has gone straight to this hall. */
  skipTo(hall: number): void {
    this.waiting = this.waiting.filter((entry) => entry.hall >= hall);
  }
  update(dt: number, { isBusy, find }: Now): void {
    this.quietFor = isBusy ? 0 : this.quietFor + dt;
    let newest: { entry: Waiting; at: THREE.Vector3 | null } | null = null;
    for (const entry of [...this.waiting]) {
      const seen = find(entry.about, entry.hall);
      if (seen.is === "past" || (seen.is === "lookedAt" && !isNeeded(entry) && !mayTell(this.told, entry.lines))) {
        this.drop(entry);
        continue;
      }
      if (seen.is !== "lookedAt") {
        entry.lookedFor = 0;
        continue;
      }
      entry.lookedFor += dt;
      const [dwell, quiet] = isRemark(entry) ? [DWELL, QUIET] : [0, 0];
      if (isBusy || entry.lookedFor < dwell || this.quietFor < quiet) continue;
      if (!newest || entry.lookedFor < newest.entry.lookedFor) newest = { entry, at: seen.at };
    }
    if (!newest) return;
    const { entry: { lines }, entry, at } = newest;
    this.drop(entry);
    this.spokenOf = { lines, at };
    rememberTold(this.told, lines);
    this.say(lines);
  }
  private drop(entry: Waiting): void {
    this.waiting.splice(this.waiting.indexOf(entry), 1);
  }
}
/** What the wagon waits for has to be said, however often it was. */
const isNeeded = ({ about }: RideLines): boolean => about === "lamp";
/** Whether it is about a thing, and not about where one is. */
const isRemark = ({ about }: RideLines): boolean => about !== undefined && about !== "lamp";
