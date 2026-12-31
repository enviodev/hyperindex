// How something sounds from where it is: on which side, how loud, how dull and with how much of the room. Numbers only.
import { clamp, lerp } from "./math.ts";

export interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Whoever listens: where, and which way the right hand is. */
export interface Ear {
  position: Point;
  right: Point;
}
export interface Heard {
  /** -1 left to 1 right. */
  pan: number;
  /** 1 for whatever is within three metres. */
  volume: number;
  /** Hertz above which it is dull. */
  below: number;
  /** How much of it goes into the room. */
  echo: number;
}

/** Of 1: with more, one ear would hear nothing, and neither would whoever has a single speaker. */
const MOST_PAN = 0.7;
/** Metres up to which everything is as loud as it is, and from which on there is nothing to hear. */
const REACHES = { fully: 3, most: 24 };
/** Hertz: right ahead, right behind, and for anything within a few metres, which goes down with every twelve. */
const BRIGHT = { ahead: 16_000, behind: 3500, near: 20_000, halvesIn: 12 };
const ECHO = { near: 0.35, more: 0.4, farthest: 20 };

export function heardFrom(point: Point, { position, right }: Ear): Heard {
  const [x, y, z] = [point.x - position.x, point.y - position.y, point.z - position.z];
  // Up and down is no side. What is ahead is a quarter of a turn from the right hand, however far down one looks.
  const level = Math.hypot(right.x, right.z) || 1;
  const [aside, ahead] = [(x * right.x + z * right.z) / level, (x * right.z - z * right.x) / level];
  const metres = Math.hypot(x, y, z);
  // Under one's own nose it is on no side.
  const around = Math.max(Math.hypot(aside, ahead), 0.3);
  return {
    pan: (MOST_PAN * aside) / around,
    volume: metres > REACHES.most ? 0 : REACHES.fully / Math.max(REACHES.fully, metres),
    below: Math.min(BRIGHT.ahead * (BRIGHT.behind / BRIGHT.ahead) ** ((1 - ahead / around) / 2), BRIGHT.near / (1 + metres / BRIGHT.halvesIn)),
    echo: ECHO.near + ECHO.more * Math.min(1, metres / ECHO.farthest),
  };
}

/** How fast a side and a level may change, in a second: whatever is quicker is heard as a jump. */
const MOST = { pan: 1.4, decibels: 28 };
/** From how it was heard to how it is to be heard, as far as that goes in `dt` seconds. */
export function towards(before: Heard, after: Heard, dt: number): Heard {
  const step = 10 ** ((MOST.decibels * dt) / 20);
  // From nothing it has to begin somewhere.
  const least = 0.01;
  const volume = clamp(Math.max(after.volume, least), Math.max(before.volume, least) / step, Math.max(before.volume, least) * step);
  return {
    pan: clamp(after.pan, before.pan - MOST.pan * dt, before.pan + MOST.pan * dt),
    volume: after.volume === 0 && volume <= least ? 0 : volume,
    below: after.below,
    echo: lerp(before.echo, after.echo, Math.min(1, dt * 10)),
  };
}
