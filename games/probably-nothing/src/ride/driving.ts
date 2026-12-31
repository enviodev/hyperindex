import { clamp } from "../engine/math.ts";
import { line } from "../world/line.ts";
import { CRUISE } from "../world/pace.ts";

/** Metres a second for each second, at most, whatever happens: a tram brakes like that, and whoever stands in it needs no strap. */
export const MOST_ACCELERATION = 1.2;
/** How much of that comes in a second. A full brake is there after 0.3 s, and nobody feels where it begins or ends. */
export const MOST_JERK = 4;
/** Metres a second that are taken off for somebody whose eyes are beside the line, so that it has nearly stopped by the time they know what they look at. */
const SLOWER_FOR_EYES = 1.8;
/** Metres a second at most while the driver reaches for something beside the line. */
const LINGERING = 1.5;
/** Metres a second at least while something is told of, so that the wagon never seems to be stuck because of it. */
const TOLD_AT_LEAST = 0.85;
/** Metres within which it stands exactly where it was sent. Nobody sees that. */
export const THERE = 0.004;
/** What is worked out here is a little off by itself. */
const HAIR = 1 + 1e-4;
/** What the wagon may turn in a second. More makes people ill. */
const MOST_TURN = (21 * Math.PI) / 180;
/** Metres it looks ahead for a bend: enough to have slowed down by the time it is there. */
const LOOKS_AHEAD = 20;
/** Metres. A stop that is nearer than this is the one that the wagon stands at. */
export const STANDS_AT = 1;
/** Metres a second from which a key is pressed again and not just twice. */
const UNDER_WAY = 0.8;
/** Seconds that it stands before it goes back for something that it couldn't stop at. */
const RESTS_BEFORE_TURNING = 0.3;
/** Metres before a thing at which it stands then: just far enough for that to be in front of the eyes. */
export const GOES_BACK_TO = 0.5;
/** Metres before a thing from which a hand gets to it. */
const ARM = 2.5;
/** Metres that the mouse wheel can turn ahead of the wagon. */
const ROLLS_AHEAD = 3;

export interface Driving {
  z: number;
  /** Less than nothing on the way back. */
  speed: number;
  /** How the speed changes just now. Nothing while it stands. */
  acceleration: number;
}
export interface Orders {
  /** Where to stand, in line space. It pulls up there by itself. Null: here, as soon as that is soft. */
  goesTo: number | null;
  /** Somebody has pressed on. It goes no faster than usual, but nothing that they look at holds it back. The story still does: nobody misses that because they are in a hurry. */
  isFast: boolean;
  isLingering: boolean;
  /** 0 to 1: how much the eyes are on something beside the line. */
  attention: number;
  /** Somebody speaks of a thing, or is about to: how many metres it is until that is beside the picture, and how long until everything about it is said. */
  tellsOf: { ahead: number; secondsLeft: number } | null;
  /** Everything that holds the wagon back, each a share of its speed: 0 stops it for as long as that is there. */
  brakes: Iterable<number>;
}

/** The speed that it comes to if it lets go of the brake, or of whatever drives it, right now. */
const settlesAt = (speed: number, acceleration: number): number => speed + (acceleration * Math.abs(acceleration)) / (2 * MOST_JERK);
/** Metres in which it comes to a stand, going forwards, if it brakes from now on as hard as it may. */
export function stoppingDistance(speed: number, acceleration: number): number {
  const excess = settlesAt(speed, acceleration);
  // It already brakes harder than it need: letting go is enough, and it stands before that is done.
  if (excess <= 0) {
    if (speed <= 0) return 0;
    const seconds = (-acceleration - Math.sqrt(Math.max(0, acceleration ** 2 - 2 * MOST_JERK * speed))) / MOST_JERK;
    return speed * seconds + (acceleration * seconds ** 2) / 2 + (MOST_JERK * seconds ** 3) / 6;
  }
  const hardest = Math.min(MOST_ACCELERATION, Math.sqrt(MOST_JERK * speed + acceleration ** 2 / 2));
  const sinksFor = (acceleration + hardest) / MOST_JERK;
  const sinks = speed * sinksFor + (acceleration * sinksFor ** 2) / 2 - (MOST_JERK * sinksFor ** 3) / 6;
  const [from, until] = [speed + (acceleration ** 2 - hardest ** 2) / (2 * MOST_JERK), hardest ** 2 / (2 * MOST_JERK)];
  const holds = Math.max(0, (from ** 2 - until ** 2) / (2 * hardest));
  return sinks + holds + hardest ** 3 / (6 * MOST_JERK ** 2);
}
/** Where it comes to a stand if it brakes now. */
export const restsAt = ({ z, speed, acceleration }: Driving): number => z - Math.sign(speed) * stoppingDistance(Math.abs(speed), acceleration * Math.sign(speed));

/** The largest number between two for which something is still so, and the lower of them if it is for none. */
function largest(low: number, high: number, isSo: (value: number) => boolean): number {
  if (isSo(high)) return high;
  for (let halvings = 0; halvings < 16; halvings++) {
    const middle = (low + high) / 2;
    if (isSo(middle)) low = middle;
    else high = middle;
  }
  return low;
}

/** Moves the wagon on by one step. However it is ordered about, its speed, its acceleration and the change of that stay within what is soft. */
export function drive(now: Driving, { goesTo, isFast, isLingering, attention, tellsOf, brakes }: Orders, dt: number): Driving {
  const { z } = now;
  const left = goesTo === null ? 0 : z - goesTo;
  const way = Math.sign(now.speed) || Math.sign(left);
  if (way === 0 || dt <= 0) return now;
  const [speed, acceleration] = [now.speed * way, now.acceleration * way];
  const share = [...brakes].reduce((all, brake) => all * brake, 1);
  // It has gone past the place, or was sent the other way: it stands first.
  const isOnItsWay = left * way > 0;
  let wanted = 0;
  if (isOnItsWay) {
    wanted = Math.min(CRUISE, MOST_TURN / line.sharpest(z, LOOKS_AHEAD)) * share;
    if (isLingering) wanted = Math.min(wanted, LINGERING);
    // On the way back it is what they look at that it goes to.
    if (!isFast && way > 0) wanted = Math.min(wanted, CRUISE - SLOWER_FOR_EYES * attention);
    if (tellsOf && way > 0) wanted = Math.min(wanted, clamp(tellsOf.ahead / Math.max(tellsOf.secondsLeft, 0.1), TOLD_AT_LEAST, CRUISE));
  }
  const after = (jerk: number) => ({ acceleration: acceleration + jerk * dt, speed: speed + acceleration * dt + (jerk * dt ** 2) / 2, metres: speed * dt + (acceleration * dt ** 2) / 2 + (jerk * dt ** 3) / 6 });
  const settlesUnder = (most: number) => (jerk: number) => {
    const then = after(jerk);
    // It never goes over it on the way up, not even for a moment. On the way down it has been over it all the time.
    return settlesAt(then.speed, then.acceleration) <= most && (acceleration <= 0 || then.speed <= most);
  };
  const [least, most] = [Math.max(-MOST_JERK, (-MOST_ACCELERATION - acceleration) / dt), Math.min(MOST_JERK, (MOST_ACCELERATION - acceleration) / dt)];
  const stands = largest(least, most, settlesUnder(0));
  let jerk = wanted > 0 ? largest(least, most, settlesUnder(wanted)) : stands;
  if (isOnItsWay && jerk > stands) jerk = largest(stands, jerk, (one) => {
    const then = after(one);
    return then.metres + stoppingDistance(then.speed, then.acceleration) <= left * way;
  });
  const next = after(jerk);
  const isThere = goesTo !== null && Math.abs(left * way - next.metres) <= THERE;
  // This one step may take the rest of it away, and is no harder than any other.
  const takesAll = -speed / dt;
  const isOver = Math.abs(takesAll) <= MOST_JERK * dt * HAIR && Math.abs(takesAll - acceleration) <= (MOST_JERK * dt * HAIR) / 2;
  // And it never turns round without having stood.
  if ((isOver || next.speed <= 0) && (isThere || wanted === 0)) return { z: isThere ? goesTo : z - next.metres * way, speed: 0, acceleration: 0 };
  return { z: z - next.metres * way, speed: next.speed * way, acceleration: next.acceleration * way };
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
  /** Seconds that it still stands before it turns round. */
  private restsFor = 0;

  constructor(start: number) {
    this.start = start;
  }

  /** On to the next place. Whoever says it again isn't held back by anything beside the line, and once more is past it to the one after. */
  go(way: Way): void {
    const { z, speed, stops, end } = way;
    const isGoingOn = !this.isRolled && this.goesTo !== null && this.goesTo < z;
    if (isGoingOn && speed < UNDER_WAY) return;
    this.isRolled = false;
    if (isGoingOn && !this.isFast) this.isFast = true;
    // Whatever it can't stop at any more is behind it already.
    else this.goesTo = nextStop(stops, isGoingOn ? this.goesTo! : Math.min(z, restsAt(way))) ?? end;
  }
  /** Somebody takes hold of a thing that is too far away to lift: up to it, and not past it. */
  reachFor(thing: number, way: Way): void {
    this.standFor(thing, thing + ARM, way);
  }
  /** Somebody looks at a thing, or has hold of it: it is to be before their eyes when the wagon stands, best from `place`. What is too near to stop at any more goes by, and the wagon comes back for it. */
  standFor(thing: number, place: number | null, way: Way): void {
    const rests = restsAt(way);
    if (place !== null && way.speed >= 0 && rests > place) this.goTo(place, way);
    else if (rests >= thing + (way.speed < 0 ? GOES_BACK_TO : 0)) this.stop();
    else this.goTo(thing + GOES_BACK_TO, way);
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
    const hasToTurn = goesTo !== null && (now.z - goesTo) * now.speed < 0;
    if (hasToTurn) this.restsFor = RESTS_BEFORE_TURNING;
    else if (goesTo === null) this.restsFor = 0;
    else if (now.speed === 0 && this.restsFor > 0) {
      this.restsFor -= dt;
      return now;
    }
    const next = drive(now, { ...orders, goesTo, isFast: this.isFast }, dt);
    if (next.speed === 0 && next.z === goesTo && next.z !== now.z) this.stop();
    return next;
  }
}
