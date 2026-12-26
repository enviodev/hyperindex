/** Why the eye is somewhere else than on what the pointer is on: something is held up or leant in to, somebody leans out of a hole, or the view is led. */
export type LookId = "held" | "outside" | "led";
export interface Look {
  as: LookId;
  /** Metres from the eye. */
  distance: number;
}
interface Manner {
  /** How soft things get that are much nearer than what is looked at, and much further: shares of the softest there is. */
  near: number;
  far: number;
  /** Seconds until the eye has nearly got there. */
  takes: number;
  /** How much of the eye is on the forest, 0 to 1. Then all of the room is a little soft. */
  outside: number;
}
/** What is soft is a garnish. In the hand of somebody who reads there may be more of it. */
const MANNERS: Record<LookId | "pointer", Manner> = {
  pointer: { near: 0.12, far: 0.2, takes: 0.12, outside: 0 },
  led: { near: 0.12, far: 0.2, takes: 0.5, outside: 0 },
  // What is held at an angle has to be sharp all over, so nothing near is soft.
  held: { near: 0, far: 0.6, takes: 0.3, outside: 0 },
  outside: { near: 0.4, far: 0, takes: 0.5, outside: 1 },
};
/** What the eye is on before anything is drawn, and as long as there is no pointer: a little way ahead. */
export const AHEAD = 5;
/** Metres into the forest. Further than any hall can be seen. */
export const OUTSIDE_AT = 30;
/** Less motion: nothing is ever pulled, so only what is behind something held is soft. */
const STILL_FAR = 0.2;
/** A critically damped spring has covered nine tenths of its way after this many of its own time constants. */
const NEARLY_THERE = 3.89;

const shown = ["nearness", "near", "far", "outside"] as const;
type Shown = Record<(typeof shown)[number], number>;

/** What the eye is on: whatever the pointer is on, unless somebody says otherwise. It gets there at once, and without going past it. */
export class Gaze {
  /** Whether things are a little soft while nothing is held up. */
  softAtRest = true;
  private look: Look | null = null;
  /** Metres to what the pointer is on. */
  private pointed = AHEAD;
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
  /** 0 to 1: how much of the eye is on what is outside. */
  get outside(): number {
    return this.now.outside;
  }
  /** Metres to what is held up or looked at on purpose. Nobody holds anything that the pointer only comes past. */
  get goal(): number {
    return this.look?.distance ?? AHEAD;
  }

  /** `pointed` is how many metres away that is which the pointer is on, or null if nobody knows: then it stays where it was. */
  update(look: Look | null, pointed: number | null, dt: number): void {
    this.look = look;
    this.pointed = pointed ?? this.pointed;
    this.follow(dt);
  }
  /** After a cut the eye is there already. */
  settle(): void {
    Object.assign(this.now, this.wanted);
    for (const name of shown) this.speed[name] = 0;
  }

  private get wanted(): Shown {
    // An eye turns evenly in shares of a metre: from the horizon to the end of the street is nothing, and from there to a hand is all of it.
    const nearness = 1 / (this.look?.distance ?? this.pointed);
    if (this.isStill) return { nearness, near: 0, far: this.look?.as === "held" ? STILL_FAR : 0, outside: 0 };
    const { near, far, outside } = MANNERS[this.look?.as ?? "pointer"];
    const soft = this.softAtRest || this.look?.as === "held" || this.look?.as === "outside" ? 1 : 0;
    return { nearness, near: near * soft, far: far * soft, outside };
  }
  private follow(dt: number): void {
    if (this.isStill) return this.settle();
    const { wanted } = this;
    const rate = NEARLY_THERE / MANNERS[this.look?.as ?? "pointer"].takes;
    const left = Math.exp(-rate * dt);
    for (const name of shown) {
      const away = this.now[name] - wanted[name];
      const push = (this.speed[name] + rate * away) * dt;
      this.speed[name] = (this.speed[name] - rate * push) * left;
      this.now[name] = wanted[name] + (away + push) * left;
    }
  }
}
