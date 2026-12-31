import { clamp } from "../engine/math.ts";

/** Pixels, with y up. */
interface Point {
  x: number;
  y: number;
}
/** What a finger has done that threw something. */
export interface Swipe {
  /** Heights of the picture a second. */
  speed: number;
  /** How far it went to the right for each pixel up. */
  slant: number;
}
/** Seconds within which a finger has to have gone so many pixels up, and at least so much more up than sideways. */
const FLICK = { within: 0.25, pixels: 24, steeper: 1.2 };
/** Seconds back from its end over which its speed is taken: a thumb starts slowly. */
const SPEED_OVER = 0.08;
/** Pixels that a finger rolls about before it goes anywhere. The time until then is no part of its speed. */
const RESTS = 3;
/** A tired finger still throws, and nobody throws it through the wall. */
const SPEED = { least: 0.8, most: 4 };
/** Metres a second, and as many more for each height of the picture a second. */
const FORWARD = { least: 1.6, more: 1.7 };
const UP = { least: 1.4, more: 0.9 };
const SIDEWAYS = 0.6;

/** Follows a finger that has come down on something that can be thrown, until it is plain whether it throws it. */
export class Flick {
  private readonly from: Point;
  private readonly height: number;
  private seconds = 0;
  private readonly path: { at: Point; second: number }[];

  /** `height`: of the picture, in pixels. */
  constructor(from: Point, height: number) {
    this.from = { x: from.x, y: from.y };
    this.height = height;
    this.path = [{ at: this.from, second: 0 }];
  }
  /** Call it for every picture. "open": it may still become one. */
  follow(dt: number, { x, y }: Point): Swipe | "open" | "no" {
    this.seconds += dt;
    this.path.push({ at: { x, y }, second: this.seconds });
    const [across, up] = [x - this.from.x, y - this.from.y];
    if (this.seconds - dt > FLICK.within) return "no";
    if (Math.hypot(across, up) < FLICK.pixels) return "open";
    if (up < FLICK.steeper * Math.abs(across)) return "no";
    if (up < FLICK.pixels) return "open";
    const since = this.path.findLast(({ at, second }) => this.seconds - second >= SPEED_OVER - 1e-6 || Math.hypot(at.x - this.from.x, at.y - this.from.y) < RESTS) ?? this.path[0]!;
    const speed = Math.hypot(x - since.at.x, y - since.at.y) / this.height / Math.max(this.seconds - since.second, 1e-3);
    return { speed: clamp(speed, SPEED.least, SPEED.most), slant: across / up };
  }
}

/** Metres a second away from the driver, up, and to the right. */
export function throwOf({ speed, slant }: Swipe): { forward: number; up: number; right: number } {
  const forward = FORWARD.least + FORWARD.more * speed;
  return { forward, up: UP.least + UP.more * speed, right: forward * slant * SIDEWAYS };
}
