import { clamp, lerp, smoothstep } from "../engine/math.ts";

/** The hall of the merge in which everybody holds their breath. */
export const HOLDS_ITS_BREATH = 6;
/** Seconds. `holds` begins once the lamps are down: how long at least and at most, and how long if nobody says anything. `apart` is from one hall to the next. */
const TAKES = { down: 2.5, up: 1.4, apart: 0.35, holds: { least: 2, most: 8, unspoken: 3 }, letGo: 1 } as const;
/** For whoever wants less motion all halls go together, and slowly. */
const STILL = { down: 3, up: 3, apart: 0 } as const;
/** The share of its light that a hall keeps: about what makes one that is lit as bright as one that nobody has lit yet. In the one with the scene there is something to see. */
export const KEEPS = { here: 0.45, elsewhere: 0.3 } as const;

export interface Breath {
  /** Seconds since it began. */
  since: number;
  /** When the last word was over, or this very moment while somebody speaks. Null: nobody has said anything yet. */
  lineEndedAt: number | null;
  /** When somebody went on without waiting for the end of it. */
  letGoAt: number | null;
  isStill: boolean;
}
/** The second at which the first lamp comes up again. */
export function risesAt({ lineEndedAt, isStill }: Pick<Breath, "lineEndedAt" | "isStill">): number {
  const { down } = isStill ? STILL : TAKES, { least, most, unspoken } = TAKES.holds;
  return down + (lineEndedAt === null ? unspoken : clamp(lineEndedAt - down, least, most));
}
/** The share of its light that a hall has, from 0 to 1: down once and up once, and all of it in the end. */
export function heldBreath(breath: Breath, hall: number): number {
  const { since, letGoAt, isStill } = breath;
  if (letGoAt !== null && since >= letGoAt) return lerp(heldBreath({ ...breath, since: letGoAt, letGoAt: null }, hall), 1, smoothstep(0, TAKES.letGo, since - letGoAt));
  const { down, up, apart } = isStill ? STILL : TAKES, away = Math.abs(hall - HOLDS_ITS_BREATH);
  const kept = away === 0 ? KEEPS.here : KEEPS.elsewhere, rises = risesAt(breath) + away * apart;
  return since < rises ? lerp(1, kept, smoothstep(0, down, since)) : lerp(kept, 1, smoothstep(0, up, since - rises));
}

/** One that is going on. */
export class HeldBreath {
  private readonly breath: Breath;
  /** How many halls it goes through. */
  private readonly halls: number;
  /** Whatever is said from now on doesn't put them out again. */
  private rises = false;
  constructor({ halls, isStill }: { halls: number; isStill: boolean }) {
    this.halls = halls;
    this.breath = { since: 0, lineEndedAt: null, letGoAt: null, isStill };
  }
  /** `speaks` is whether somebody tells the story, and `goesOn` whether the wagon is somewhere else by now, or in a hurry. */
  update(dt: number, { speaks, goesOn }: { speaks: boolean; goesOn: boolean }): void {
    const { breath } = this;
    breath.since += dt;
    if (speaks && !this.rises) breath.lineEndedAt = breath.since;
    else if (breath.since > risesAt(breath)) this.rises = true;
    if (goesOn) breath.letGoAt ??= breath.since - dt;
  }
  at(hall: number): number {
    return heldBreath(this.breath, hall);
  }
  /** The lamps are as low as they get, or have been: now is when nobody would notice a change. */
  get isTurned(): boolean {
    const { since, letGoAt, isStill } = this.breath;
    return letGoAt !== null || since >= (isStill ? STILL : TAKES).down;
  }
  get isOver(): boolean {
    return this.isTurned && Array.from({ length: this.halls }, (_, hall) => this.at(hall)).every((share) => share === 1);
  }
}
