import { clamp } from "../engine/math.ts";

interface Point {
  x: number;
  y: number;
}
/** Radians. */
interface Way {
  yaw: number;
  pitch: number;
}
/** How hard an arm pulls the torch to where it should be, and how much of the swing it takes out: a little is left. */
const ARM = { lazy: 6.5, led: 16, busy: 26, steady: 0.72 };
/** It never swings all the way out of the picture, which is as far as this share of it. A finger takes it to the very edge. */
const STAYS_IN = 0.86;
const STEP = 1 / 120;
const wrapped = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** The torch in a hand that comes after the head: late, a little too far, and then there. */
export class TrailingLight {
  /** Where in the picture it shines, -1 to 1 on both axes. */
  readonly at = { x: 0, y: 0 };
  private readonly way: Way = { yaw: 0, pitch: 0 };
  private readonly speed: Way = { yaw: 0, pitch: 0 };

  /** `eye` is the way the picture looks, `half` the angles from its middle to its side and top, and `goal` a place in it. `isHeld`: a finger on the glass leads it. `isStill`: it goes there without a swing. */
  update(dt: number, { eye, half, goal, isBusy, isHeld, isStill }: { eye: Way; half: Point; goal: Point; isBusy: boolean; isHeld: boolean; isStill: boolean }): void {
    const wants: Way = { yaw: eye.yaw - Math.atan(goal.x * Math.tan(half.x)), pitch: eye.pitch + Math.atan(goal.y * Math.tan(half.y)) };
    const pull = isBusy ? ARM.busy : isHeld ? ARM.led : ARM.lazy;
    const steady = isStill ? 1 : ARM.steady;
    for (let left = Math.min(dt, 0.25); left > 1e-6; left -= STEP) {
      const seconds = Math.min(left, STEP);
      for (const axis of ["yaw", "pitch"] as const) {
        this.speed[axis] += (pull ** 2 * wrapped(wants[axis] - this.way[axis]) - 2 * steady * pull * this.speed[axis]) * seconds;
        this.way[axis] = wrapped(this.way[axis] + this.speed[axis] * seconds);
      }
    }
    const edge = isHeld ? 1 : STAYS_IN;
    const inPicture = (angle: number, side: number) => clamp(Math.tan(clamp(angle, -1.5, 1.5)) / Math.tan(side), -edge, edge);
    this.at.x = isBusy ? goal.x : inPicture(wrapped(eye.yaw - this.way.yaw), half.x);
    this.at.y = isBusy ? goal.y : inPicture(wrapped(this.way.pitch - eye.pitch), half.y);
    // What has left the picture waits at its edge.
    if (Math.abs(this.at.x) === edge) this.way.yaw = wrapped(eye.yaw - Math.atan(this.at.x * Math.tan(half.x)));
  }
}
