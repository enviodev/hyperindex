import { clamp } from "../engine/math.ts";

// On glass there is one finger for everything. One that slides turns the head, and one that stays holds the light there and brings it closer.

interface Point {
  x: number;
  y: number;
}
/** Pixels that a finger rolls about without going anywhere, and seconds after which one that stays is more than a tap. */
const STAYS = { pixels: 14, seconds: 0.22 };

/** What a finger that has nothing in it is doing. */
export class Finger {
  does: "nothing" | "touches" | "slides" | "stays" = "nothing";
  private readonly cameDown = { x: 0, y: 0 };
  private seconds = 0;

  /** `isFree`: it is on the glass, and on nothing that it could pull or carry. `size` is the picture, in pixels. */
  update(dt: number, at: Point, isFree: boolean, size: { width: number; height: number }): void {
    if (!isFree) {
      this.does = "nothing";
      return;
    }
    if (this.does === "nothing") {
      Object.assign(this.cameDown, { x: at.x, y: at.y });
      this.seconds = 0;
      this.does = "touches";
    }
    if (this.does !== "touches") return;
    this.seconds += dt;
    if (Math.hypot((at.x - this.cameDown.x) * size.width, (at.y - this.cameDown.y) * size.height) / 2 > STAYS.pixels) this.does = "slides";
    else if (this.seconds > STAYS.seconds) this.does = "stays";
  }
}

/** Radians. */
interface Way {
  yaw: number;
  pitch: number;
}
/** How hard an arm pulls the torch to where it should be, and how much of the swing it takes out: a little is left. */
const ARM = { lazy: 6.5, busy: 26, steady: 0.72 };
/** It never swings all the way out of the picture, which is as far as this share of it. */
const STAYS_IN = 0.86;
const STEP = 1 / 120;
const wrapped = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** The torch in a hand that comes after the head: late, a little too far, and then there. */
export class TrailingLight {
  /** Where in the picture it shines, -1 to 1 on both axes. */
  readonly at = { x: 0, y: 0 };
  private readonly way: Way = { yaw: 0, pitch: 0 };
  private readonly speed: Way = { yaw: 0, pitch: 0 };

  /** `eye` is the way the picture looks, `half` the angles from its middle to its side and top, and `goal` a place in it. `isStill`: it goes there without a swing. */
  update(dt: number, { eye, half, goal, isBusy, isStill }: { eye: Way; half: Point; goal: Point; isBusy: boolean; isStill: boolean }): void {
    const wants: Way = { yaw: eye.yaw - Math.atan(goal.x * Math.tan(half.x)), pitch: eye.pitch + Math.atan(goal.y * Math.tan(half.y)) };
    const pull = isBusy ? ARM.busy : ARM.lazy;
    const steady = isStill ? 1 : ARM.steady;
    for (let left = Math.min(dt, 0.25); left > 1e-6; left -= STEP) {
      const seconds = Math.min(left, STEP);
      for (const axis of ["yaw", "pitch"] as const) {
        this.speed[axis] += (pull ** 2 * wrapped(wants[axis] - this.way[axis]) - 2 * steady * pull * this.speed[axis]) * seconds;
        this.way[axis] = wrapped(this.way[axis] + this.speed[axis] * seconds);
      }
    }
    const inPicture = (angle: number, side: number) => clamp(Math.tan(clamp(angle, -1.5, 1.5)) / Math.tan(side), -STAYS_IN, STAYS_IN);
    this.at.x = isBusy ? goal.x : inPicture(wrapped(eye.yaw - this.way.yaw), half.x);
    this.at.y = isBusy ? goal.y : inPicture(wrapped(this.way.pitch - eye.pitch), half.y);
    // What has left the picture waits at its edge.
    if (Math.abs(this.at.x) === STAYS_IN) this.way.yaw = wrapped(eye.yaw - Math.atan(this.at.x * Math.tan(half.x)));
  }
}
