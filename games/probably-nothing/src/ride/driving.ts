import { clamp } from "../engine/math.ts";
import { line } from "../world/line.ts";

/** Metres a second: slow enough to look round on the way, even with a telephone held upright, where a thing beside the line is only seen for a moment. */
export const CRUISE = 3;
/** For whoever presses the key again while it rolls. */
const FAST = 10;
/** Metres a second at most while the driver reaches for something beside the line. */
const LINGERING = 1.5;
/**
 * What is spoken of is so many metres ahead when the last word is said: any nearer, and it is beside the picture. The wagon never seems to be stuck because of it.
 * It `eases` into that, in metres a second for each second: a story that begins with a brake is a story that nobody listens to.
 */
const TOLD = { ahead: 2, slowest: 0.9, fastest: 2.6, eases: 1.2 };
/** Metres a second, for each second. It sets off at once and very softly, and more with every metre a second that it has. Pulling up for a stop is planned from far enough away, and `stops` is for whoever looks aside. */
const CHANGES = { starts: { least: 0.4, grows: 1.5, most: 1.6 }, startsFast: 3, pullsUp: 1, pullsUpFast: 2.6, slows: 3, stops: 6 };
/** So that the last centimetres don't take for ever. */
const ROLLS_OUT = 0.15;
/** What the wagon may turn in a second. More makes people ill. */
const MOST_TURN = (21 * Math.PI) / 180;
/** Metres it looks ahead for a bend: enough to have slowed down by the time it is there. */
const LOOKS_AHEAD = 20;
/** Metres. A stop that is nearer than this is the one that the wagon stands at. */
export const STANDS_AT = 1;
/** Metres a second from which a key is pressed again and not just twice. */
const UNDER_WAY = 0.8;
/** Metres before a thing from which a hand gets to it. */
const ARM = 2.5;
/** Metres that the mouse wheel can turn ahead of the wagon. */
const ROLLS_AHEAD = 3;

export interface Driving {
  z: number;
  /** Less than nothing on the way back. */
  speed: number;
}
export interface Orders {
  /** Where to stand, in line space. It pulls up there by itself. Null: here, now. */
  goesTo: number | null;
  isFast: boolean;
  isLingering: boolean;
  /** Somebody speaks of a thing, or is about to: how many metres it is ahead, and how long until everything about it is said. */
  tellsOf: { ahead: number; secondsLeft: number } | null;
  /** Everything that holds the wagon back, each a share of its speed: 0 stops it for as long as that is there. */
  brakes: Iterable<number>;
}

/** Moves the wagon on by one step. */
export function drive({ z, speed }: Driving, { goesTo, isFast, isLingering, tellsOf, brakes }: Orders, dt: number): Driving {
  const way = goesTo === null ? 0 : Math.sign(z - goesTo);
  const left = goesTo === null ? 0 : Math.abs(z - goesTo);
  const share = [...brakes].reduce((all, brake) => all * brake, 1);
  const isTelling = tellsOf !== null && !isFast && way > 0;
  let wanted = isFast ? FAST : CRUISE;
  wanted = Math.min(wanted, MOST_TURN / line.sharpest(z, LOOKS_AHEAD)) * share;
  if (isLingering) wanted = Math.min(wanted, LINGERING);
  const told = isTelling ? clamp((tellsOf.ahead - TOLD.ahead) / Math.max(tellsOf.secondsLeft, 0.1), TOLD.slowest, TOLD.fastest) : Infinity;
  const eases = told < wanted;
  wanted = Math.min(wanted, told);
  // The speed from which it just comes to a stand there.
  const pullingUp = Math.sqrt(2 * (isFast ? CHANGES.pullsUpFast : CHANGES.pullsUp) * left);
  const isPullingUp = share > 0 && pullingUp < wanted;
  if (isPullingUp) wanted = Math.max(ROLLS_OUT, pullingUp);
  const goal = way * wanted;
  const isStarting = Math.abs(goal) > Math.abs(speed) && goal * speed >= 0;
  const change = isStarting ? (isFast ? CHANGES.startsFast : Math.min(CHANGES.starts.most, CHANGES.starts.least + Math.abs(speed) * CHANGES.starts.grows)) : way === 0 || share === 0 || goal * speed < 0 ? CHANGES.stops : eases && !isPullingUp ? TOLD.eases : CHANGES.slows;
  const next = speed + clamp(goal - speed, -change * dt, change * dt);
  const moved = z - next * dt;
  const isThere = goesTo !== null && (z - goesTo) * (moved - goesTo) <= 0;
  return isThere ? { z: goesTo, speed: 0 } : { z: moved, speed: next };
}

/** The first of these places that is further on than `z`, and the last one that is behind it. Where the wagon stands already is neither. */
export const nextStop = (stops: readonly number[], z: number): number | null => stops.reduce<number | null>((next, stop) => (stop < z - STANDS_AT && (next === null || stop > next) ? stop : next), null);
export const lastStop = (stops: readonly number[], z: number): number | null => stops.reduce<number | null>((last, stop) => (stop > z + STANDS_AT && (last === null || stop < last) ? stop : last), null);

/** Where the wagon may stand and how far it can go: it changes on the way, as jobs are done. */
export interface Way extends Driving {
  /** The places to stand at, in any order. */
  stops: readonly number[];
  /** Of the line. */
  end: number;
}

/** What the eyes, the keys and the mouse wheel mean. It never sends the wagon anywhere by itself. */
export class Driver {
  /** Null: it stands, or is told to. */
  goesTo: number | null = null;
  isFast = false;
  /** By the mouse wheel. */
  isRolled = false;
  /** Nobody goes back further than where the ride began. */
  private readonly start: number;

  constructor(start: number) {
    this.start = start;
  }

  /** On to the next place. Whoever says it again gets there sooner, and once more is past it to the one after. */
  go({ z, speed, stops, end }: Way): void {
    const isGoingOn = !this.isRolled && this.goesTo !== null && this.goesTo < z;
    if (isGoingOn && speed < UNDER_WAY) return;
    this.isRolled = false;
    if (isGoingOn && !this.isFast) this.isFast = true;
    else this.goesTo = nextStop(stops, isGoingOn ? this.goesTo! : z) ?? end;
  }
  /** Somebody takes hold of a thing that is too far away to lift: up to it, and not past it. */
  reachFor(thing: number, { z, stops, end }: Way): void {
    const place = thing + ARM;
    if (place < z) this.goTo(place, { z, speed: 0, stops, end });
    else this.stop();
  }
  /** Up to a place that somebody looks at, on or back, but not past the next one to stand at: what is told there would never be heard. */
  goTo(place: number, { z, stops, end }: Way): void {
    this.isFast = this.isRolled = false;
    this.goesTo = clamp(place, Math.max(end, ...stops.filter((stop) => stop < z)), this.start);
  }
  stop(): void {
    this.goesTo = null;
    this.isFast = this.isRolled = false;
  }
  canGoBack(z: number): boolean {
    return z < this.start - STANDS_AT;
  }
  /** To the place before this one, and said again to the one before that. */
  back({ z, speed, stops }: Way): void {
    const isGoingBack = !this.isRolled && this.goesTo !== null && this.goesTo > z;
    if (isGoingBack && -speed < UNDER_WAY) return;
    this.isFast = this.isRolled = false;
    this.goesTo = lastStop(stops, isGoingBack ? this.goesTo! : z) ?? this.start;
  }
  /** So many metres on, or back if less than nothing. */
  roll(metres: number, { z, end }: Way): void {
    this.isRolled = true;
    this.goesTo = clamp((this.goesTo ?? z) - metres, Math.max(z - ROLLS_AHEAD, end), Math.min(z + ROLLS_AHEAD, this.start));
  }
  /** One step of the wagon. Nothing gets past `barrier`, and it has arrived once it came to a stand there or where it was sent. */
  drive(now: Driving, barrier: number, orders: Omit<Orders, "goesTo" | "isFast">, dt: number): Driving {
    const goesTo = this.goesTo === null ? null : Math.max(this.goesTo, barrier);
    const next = drive(now, { ...orders, goesTo, isFast: this.isFast }, dt);
    if (next.speed === 0 && next.z === goesTo && next.z !== now.z) this.stop();
    return next;
  }
}
