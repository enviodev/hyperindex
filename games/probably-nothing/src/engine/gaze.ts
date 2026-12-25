/** How somebody looks at something, from a glance to a thing in the hand. */
export type LookId = "room" | "lit" | "thing" | "held" | "outside";
export interface Look {
  as: LookId;
  /** Whatever it is: the same thing twice is one look. */
  on: unknown;
  /** Metres from the eye. */
  distance: number;
}
interface Manner {
  /** How soft things get that are much nearer than what is looked at, and much further: shares of the softest there is. */
  near: number;
  far: number;
  /** Seconds that somebody has to look before the eye believes it, and until it has nearly got there. */
  dwell: number;
  takes: number;
  /** How sharp the forest is. */
  outside: number;
}
const MANNERS: Record<LookId | "ride", Manner> = {
  ride: { near: 0.2, far: 0.16, dwell: 0, takes: 0.7, outside: 0.35 },
  room: { near: 0.2, far: 0.2, dwell: 0, takes: 0.7, outside: 0.35 },
  lit: { near: 0.25, far: 0.45, dwell: 0.25, takes: 0.45, outside: 0.2 },
  thing: { near: 0.35, far: 0.8, dwell: 0.12, takes: 0.3, outside: 0 },
  // What is held at an angle has to be sharp all over, so nothing near is soft.
  held: { near: 0, far: 0.9, dwell: 0, takes: 0.3, outside: 0 },
  outside: { near: 0.8, far: 0, dwell: 0.4, takes: 0.6, outside: 1 },
};
/** On a machine that has nothing to spare the lens waits for something to look at. */
const AT_REST: readonly (LookId | "ride")[] = ["ride", "room", "lit"];
/** What is looked at on the line when nothing is: a little way ahead. */
const AHEAD = 5;
/** Metres into the forest. Further than any hall can be seen. */
export const OUTSIDE_AT = 30;
/** Seconds that the eye stays with a thing after somebody has looked away, in case they come back. */
const LINGERS = 0.5;
/** Seconds from one change of mind to the next, or it would hunt. */
const SETTLES = 0.8;
/** Less motion: nothing is ever pulled. */
const STILL = { far: 0.2, outside: 0.7 };
/** A critically damped spring has covered nine tenths of its way after this many of its own time constants. */
const NEARLY_THERE = 3.89;

const shown = ["nearness", "near", "far", "outside"] as const;
type Shown = Record<(typeof shown)[number], number>;

/**
 * What the eye is on. It only turns to what somebody has looked at for a moment, stays a moment longer, and gets
 * there without going past it. It never looks for anything by itself.
 */
export class Gaze {
  /** Whether things are a little soft when nobody looks at anything. */
  softAtRest = true;
  private look: Look | null = null;
  private candidate: Look | null = null;
  private lookedFor = 0;
  private lookedAwayFor = 0;
  private sinceChange = Infinity;
  private readonly now: Shown = { nearness: 1 / AHEAD, near: 0, far: 0, outside: 0 };
  private readonly speed: Shown = { nearness: 0, near: 0, far: 0, outside: 0 };
  /** For whoever wants less motion. They can say so at any time. */
  isStill = false;

  constructor() {
    this.settle();
  }

  /** Metres to what is sharpest now. */
  get distance(): number {
    return 1 / this.now.nearness;
  }
  get near(): number {
    return this.now.near;
  }
  get far(): number {
    return this.now.far;
  }
  /** 0 to 1: how sharp whatever is outside is. */
  get outside(): number {
    return this.now.outside;
  }
  /** Metres to where the eye is going. */
  get goal(): number {
    return this.look?.distance ?? AHEAD;
  }

  /** `seen` is what somebody looks at in this very frame, or null. */
  update(seen: Look | null, dt: number): void {
    this.sinceChange += dt;
    if (isSame(seen, this.look)) {
      this.look = seen;
      this.candidate = null;
      this.lookedAwayFor = 0;
    } else {
      this.lookedAwayFor += dt;
      this.lookedFor = isSame(seen, this.candidate) ? this.lookedFor + dt : 0;
      this.candidate = seen;
      const isRest = seen === null || seen.as === "room", wasRest = this.look === null || this.look.as === "room";
      const { dwell } = MANNERS[seen?.as ?? "ride"];
      if (isRest ? wasRest || this.look?.as === "held" || this.lookedAwayFor >= LINGERS : dwell === 0 || (this.lookedFor >= dwell && this.sinceChange >= SETTLES)) this.turnTo(seen);
      // Going from one thing to the next without a stop is looking at none of them.
      else if (!isRest && !wasRest && this.lookedAwayFor >= LINGERS && this.lookedFor < dwell) this.turnTo(null);
    }
    this.follow(dt);
  }
  /** After a cut the eye is there already. */
  settle(): void {
    Object.assign(this.now, this.wanted);
    for (const name of shown) this.speed[name] = 0;
  }

  private turnTo(look: Look | null): void {
    this.look = look;
    this.lookedAwayFor = 0;
    this.sinceChange = 0;
  }
  private get wanted(): Shown {
    // What is held at arm's length has to be read, whoever wants less motion.
    if (this.isStill) return { nearness: 1 / (this.look?.as === "held" ? this.goal : AHEAD), near: 0, far: this.softAtRest ? STILL.far : 0, outside: STILL.outside };
    const as = this.look?.as ?? "ride";
    const { near, far, outside } = MANNERS[as];
    const soft = this.softAtRest || !AT_REST.includes(as) ? 1 : 0;
    // An eye turns evenly in shares of a metre: from the horizon to the end of the street is nothing, and from there to a hand is all of it.
    return { nearness: 1 / this.goal, near: near * soft, far: far * soft, outside };
  }
  private follow(dt: number): void {
    if (this.isStill) return this.settle();
    const { wanted } = this;
    const rate = NEARLY_THERE / MANNERS[this.look?.as ?? "ride"].takes;
    const left = Math.exp(-rate * dt);
    for (const name of shown) {
      const away = this.now[name] - wanted[name];
      const push = (this.speed[name] + rate * away) * dt;
      this.speed[name] = (this.speed[name] - rate * push) * left;
      this.now[name] = wanted[name] + (away + push) * left;
    }
  }
}
const isSame = (a: Look | null, b: Look | null) => a?.on === b?.on && a?.as === b?.as;
