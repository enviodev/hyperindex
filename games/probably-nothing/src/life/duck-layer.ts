import { approach } from "../engine/math.ts";

/** What comes on top of what a scene tells a duck to do. All of it is 0 at rest, and radians if nothing else is said. */
export interface Extra {
  /** Below 0 it is flatter, and as much wider. */
  stretch: number;
  /** The head by itself: round, down, and to its side. */
  looks: number;
  nods: number;
  tip: number;
  /** All of the duck, about its base: forwards, and to its own left. */
  topple: number;
  toppleAside: number;
  /** 0 to 1: how far the head has come from where the scene has it to the driver's eyes. */
  sees: number;
}
const AT_REST: Readonly<Extra> = { stretch: 0, looks: 0, nods: 0, tip: 0, topple: 0, toppleAside: 0, sees: 0 };
const PARTS = Object.keys(AT_REST) as (keyof Extra)[];

/** Who may move a duck, the least first: whoever comes later here takes it from the others. */
const RANKS = ["breath", "look", "whistle", "touch", "fall", "story"] as const;
export type Mover = (typeof RANKS)[number];
/** Breath goes on under all of them but a fall and the story, and a duck that is touched squeaks, so it is seen to give even in the middle of the story. */
const LETS_GO_ON: Partial<Record<Mover, readonly Mover[]>> = { look: ["breath"], whistle: ["breath"], touch: ["breath"], story: ["touch"] };
const takesItFrom = (one: Mover, other: Mover): boolean => RANKS.indexOf(one) > RANKS.indexOf(other) && !LETS_GO_ON[one]?.includes(other);
/** Radians that a neck turns, and up and down. */
export const NECK_TURNS = { most: 1.6, up: 0.6, down: 0.7 };
/** How fast one gives way to another. */
const RATE = 12;
/** A share of a movement that nobody sees any more. */
const GONE = 0.002;

interface Wish {
  extra: Extra;
  /** How much of it is done, 0 to 1. */
  share: number;
  isWanted: boolean;
}
/** Which duck it is: the scene that it is in, and its place there, whatever else is in sight. */
export const duckKey = (scene: string, place: number): string => `${scene} ${place}`;

/**
 * Every movement of a duck that isn't in its scene goes through here: whoever wants one says so once in each picture, and
 * the highest of them has the duck while the others fade. It belongs to the duck and not to its place in the picture.
 */
export class DuckLayer {
  /** Whoever looks up at the driver now: one at a time, in all the scenes together. */
  looking: string | null = null;
  private readonly wishes = new Map<string, Map<Mover, Wish>>();
  private readonly mixed = new Map<string, Extra>();

  /** What comes on top in this picture. */
  of(key: string): Readonly<Extra> {
    return this.mixed.get(key) ?? AT_REST;
  }
  /** For the next picture. Begin and end at 0, for a wish that is new is done at once. */
  wants(key: string, mover: Mover, extra: Partial<Extra>): void {
    let wishes = this.wishes.get(key);
    if (!wishes) this.wishes.set(key, (wishes = new Map()));
    const wish = wishes.get(mover);
    if (wish) Object.assign(wish, { extra: { ...AT_REST, ...extra }, isWanted: true });
    else wishes.set(mover, { extra: { ...AT_REST, ...extra }, share: this.isFree(wishes, mover) ? 1 : 0, isWanted: true });
  }
  /** Once in a picture, after everybody has been drawn and has said what they want. */
  update(dt: number): void {
    this.mixed.clear();
    for (const [key, wishes] of this.wishes) {
      const extra = { ...AT_REST };
      for (const [mover, wish] of wishes) {
        wish.share = approach(wish.share, Number(wish.isWanted && this.isFree(wishes, mover)), RATE, dt);
        if (!wish.isWanted && wish.share < GONE) wishes.delete(mover);
        for (const part of PARTS) extra[part] += wish.extra[part] * wish.share;
      }
      for (const wish of wishes.values()) wish.isWanted = false;
      if (wishes.size) this.mixed.set(key, extra);
      else this.wishes.delete(key);
    }
  }
  /** Nobody who goes before this one wants the duck. */
  private isFree(wishes: ReadonlyMap<Mover, Wish>, mover: Mover): boolean {
    return [...wishes].every(([other, { isWanted }]) => !isWanted || !takesItFrom(other, mover));
  }
}
