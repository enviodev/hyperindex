import { approach } from "./math.ts";

// On glass there is one finger for everything. One that slides turns the head. One that stays holds the light there and brings it closer, and takes both along wherever it goes from then on.

interface Point {
  x: number;
  y: number;
}
/** Pixels that a finger rolls about without going anywhere, and seconds after which it is more than a tap. */
const STAYS = { pixels: 10, seconds: 0.28 };
/** It is no longer where it came down. */
export const hasMoved = (pixels: number): boolean => pixels > STAYS.pixels;
/** It is there for longer than a tap. */
export const hasStayed = (seconds: number): boolean => seconds > STAYS.seconds;

/** What a finger that has nothing in it is doing. */
export class Finger {
  does: "nothing" | "touches" | "slides" | "stays" = "nothing";
  /** Who has it besides the head. "hands": it may be throwing something, or has done something already and is still on the glass. "button": it is on one, so it only turns the head once it has slid off it. */
  isFor: "hands" | "button" | null = null;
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
    if (this.does === "slides" || this.does === "stays") return;
    this.seconds += dt;
    if (this.isFor === "hands") return;
    if (hasMoved(Math.hypot((at.x - this.cameDown.x) * size.width, (at.y - this.cameDown.y) * size.height) / 2)) this.does = "slides";
    else if (hasStayed(this.seconds) && this.isFor !== "button") this.does = "stays";
  }
}

/** How much further the head goes than the finger that drags the picture round, and how soon it stops after that. */
const GOES = { across: 1.8, up: 1.4, stops: 10 };
/** Radians a second that nobody sees. */
const STILL = 0.05;

/** The picture under a finger that slides: it goes along, and a little further once the finger has let go. */
export class DraggedView {
  private spin = 0;
  private last: Point | null = null;

  /** It is under a finger, or still goes on after one. */
  get isMoving(): boolean {
    return this.last !== null || Math.abs(this.spin) > STILL;
  }
  stop(): void {
    this.spin = 0;
    this.last = null;
  }
  /** Radians to the left and up since the last picture. `finger` is null while none slides, and `half` the angles from the middle of the picture to its side and top. */
  update(dt: number, finger: Point | null, half: Point): { left: number; up: number } {
    const { last } = this;
    this.last = finger && { x: finger.x, y: finger.y };
    if (!finger) {
      this.spin = approach(this.spin, 0, GOES.stops, dt);
      return { left: this.spin * dt, up: 0 };
    }
    if (!last) return { left: 0, up: 0 };
    const left = (finger.x - last.x) * half.x * GOES.across;
    this.spin = approach(this.spin, left / Math.max(dt, 1e-3), 20, dt);
    return { left, up: (last.y - finger.y) * half.y * GOES.up };
  }
}
