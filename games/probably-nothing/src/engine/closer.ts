import * as THREE from "three";
import { approach, clamp } from "./math.ts";

/** Something worth a closer look, as it is in the last picture: -1 to 1 from its left to its right, and from its bottom to its top. */
export interface Frame {
  id: unknown;
  left: number;
  right: number;
  bottom: number;
  top: number;
}
interface Point {
  x: number;
  y: number;
}

/** Seconds that a pointer rests on something before the view comes closer to it, and that it may be off it before the view goes back. */
const RESTS = 0.45;
const FORGIVES = 0.35;
/** A pointer that goes slower than this rests: pictures a second. */
const RESTING = 0.35;
/** How much of the picture it fills in the end, how far that may go, and what isn't worth going for. */
const FILLS = 0.72;
const EDGE = 0.93;
const NEAREST = 4.5;
/** A tag from the recording and an envelope have a second line, which is small, so words under a finger may come closer than other things. */
export const WORDS = 9;
const LEAST = 1.15;
/** So long or so high that nobody wants all of it at once: only its shorter side has to fit. */
const LONG = 2.2;
/** How much larger everything gets while a finger stays on it, at least. */
export const HELD = 2.1;
const RATE = { closer: 2.4, back: 3.2, pinned: 4.5 };

/** The view comes closer by itself to what somebody looks at. What is under the pointer stays under it, all the way there and back. */
export class Closer {
  /** How many times larger everything is. */
  private times = 1;
  private goal = 1;
  private on: unknown = null;
  private restsFor = 0;
  private offFor = 0;
  /** Left with a press. Not again before the pointer has been somewhere else. */
  private declined: unknown = null;
  private pin: { id: unknown; at: Point } | null = null;
  /** 0 keeps the place under the pointer, 1 has the middle of what is pinned in the middle of the picture. */
  private centred = 0;
  private readonly was: Point = { x: 0, y: 0 };
  /** How far words that would be cut off by the edge of the picture have been brought in. */
  private readonly nudge: Point = { x: 0, y: 0 };
  /** What was at `from` without coming closer is at `to` in the picture. */
  private readonly from: Point = { x: 0, y: 0 };
  private readonly to: Point = { x: 0, y: 0 };

  get isPinned(): boolean {
    return this.pin !== null;
  }
  get isClose(): boolean {
    return this.goal > 1;
  }
  /** Goes there at once and stays, until `unpin`. */
  pinTo(id: unknown): void {
    this.pin = { id, at: { ...this.from } };
  }
  unpin(): void {
    this.declined = this.pin?.id ?? null;
    this.pin = null;
    this.forget();
  }
  private forget(): void {
    this.on = null;
    this.goal = 1;
    this.restsFor = this.offFor = 0;
  }

  /** `under` is what the pointer is on. `find` tells where what is pinned is now. `isFree` is while a pointer that rests may bring the view closer, and `isHeld` while a finger stays on something. `words` are those that belong to it. */
  update(dt: number, { pointer, aspect, under, find, isFree, isHeld = false, words = null, isCut }: { pointer: Point; aspect: number; under: Frame | null; find: (id: unknown) => Frame | null; isFree: boolean; isHeld?: boolean; words?: Frame | null; isCut: boolean }): void {
    const speed = Math.hypot(pointer.x - this.was.x, pointer.y - this.was.y) / Math.max(dt, 1e-3);
    Object.assign(this.was, pointer);
    const pinned = this.pin && find(this.pin.id);
    if (this.pin && !pinned) this.unpin();
    // On the way back all kinds of things pass under a pointer that lies still.
    if (under?.id !== this.declined && this.times < 1.02 && this.centred < 0.02) this.declined = null;
    if (pinned) {
      const frame = this.asFromAfar(pinned);
      this.pin!.at = middleOf(frame);
      this.goal = timesFor(frame, { x: 0, y: 0 }, aspect, true);
    } else if (isHeld) this.goal = words ? clamp((2 * FILLS) / widthOf(this.asFromAfar(words)), HELD, WORDS) : HELD;
    else if (!isFree || isCut) this.forget();
    else if (under && this.declined === null) {
      if (under.id !== this.on) [this.on, this.restsFor] = [under.id, 0];
      this.offFor = 0;
      this.restsFor = speed < RESTING ? this.restsFor + dt : 0;
      const goal = timesFor(this.asFromAfar(under), pointer, aspect, false);
      if (this.restsFor >= RESTS || this.goal > 1) this.goal = goal;
    } else if (this.goal > 1 && (this.offFor += dt) > FORGIVES) this.forget();
    else if (this.goal === 1) this.on = null;

    if (isCut) [this.times, this.centred] = [this.goal, pinned ? 1 : 0];
    else {
      this.times = Math.exp(approach(Math.log(this.times), Math.log(this.goal), pinned ? RATE.pinned : this.goal > this.times ? RATE.closer : RATE.back, dt));
      this.centred = approach(this.centred, pinned ? 1 : 0, RATE.pinned, dt);
    }
    const at = this.pin?.at ?? this.from;
    const inside = isHeld && words && !pinned ? this.asFromAfar(words) : null;
    const nudge = { x: inside ? bringsIn(inside.left, inside.right, pointer.x, this.times) : 0, y: inside ? bringsIn(inside.bottom, inside.top, pointer.y, this.times) : 0 };
    for (const axis of ["x", "y"] as const) {
      this.from[axis] = THREE.MathUtils.lerp(pointer[axis], pinned || this.centred > 0.01 ? at[axis] : pointer[axis], this.centred);
      this.nudge[axis] = isCut ? nudge[axis] : approach(this.nudge[axis], nudge[axis], RATE.closer, dt);
      this.to[axis] = pointer[axis] * (1 - this.centred) + this.nudge[axis];
    }
  }
  /** Where it would be in the picture if nobody had come closer. */
  private asFromAfar(frame: Frame): Frame {
    const back = (axis: "x" | "y", at: number) => this.from[axis] + (at - this.to[axis]) / this.times;
    return { id: frame.id, left: back("x", frame.left), right: back("x", frame.right), bottom: back("y", frame.bottom), top: back("y", frame.top) };
  }
  /** Turns and narrows the view of a camera that is where it would be without this. */
  apply(camera: THREE.PerspectiveCamera): void {
    if (this.times < 1.001 && this.centred < 0.001 && Math.hypot(this.nudge.x, this.nudge.y) < 0.001) return;
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const towards = ({ x, y }: Point, tan: number) => new THREE.Vector3(x * tan * camera.aspect, y * tan, -1).normalize();
    const near = half / this.times;
    camera.quaternion.multiply(new THREE.Quaternion().setFromUnitVectors(towards(this.to, near), towards(this.from, half)));
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(near));
    camera.updateProjectionMatrix();
  }
}

/** How far something between two places has to be moved to be in the picture once everything around `at` is so many times larger. */
const bringsIn = (from: number, to: number, at: number, times: number): number => Math.max(0, -EDGE - (at + (from - at) * times)) + Math.min(0, EDGE - (at + (to - at) * times));
const widthOf = ({ left, right }: Frame): number => right - left;
const middleOf = ({ left, right, bottom, top }: Frame): Point => ({ x: (left + right) / 2, y: (bottom + top) / 2 });
/** How much closer brings all of it into the picture, with the place under `at` staying where it is. */
function timesFor(frame: Frame, at: Point, aspect: number, isCentred: boolean): number {
  const [width, height] = [frame.right - frame.left, frame.top - frame.bottom];
  const shape = (width * aspect) / height;
  const middle = middleOf(frame);
  const [x, y] = isCentred ? [middle.x, middle.y] : [at.x, at.y];
  const inWidth = Math.min((2 * FILLS) / width, (EDGE - at.x) / Math.max(frame.right - x, 1e-3), (EDGE + at.x) / Math.max(x - frame.left, 1e-3));
  const inHeight = Math.min((2 * FILLS) / height, (EDGE - at.y) / Math.max(frame.top - y, 1e-3), (EDGE + at.y) / Math.max(y - frame.bottom, 1e-3));
  const times = clamp(shape > LONG ? inHeight : shape < 1 / LONG ? inWidth : Math.min(inWidth, inHeight), 1, NEAREST);
  return times < LEAST ? 1 : times;
}

const corner = new THREE.Vector3();
/** Where a box of the world is in the picture. Null: some of it is behind the eye. */
export const frameOf = (id: unknown, { min, max }: THREE.Box3, camera: THREE.PerspectiveCamera): Frame | null =>
  frameAround(id, Array.from({ length: 8 }, (_, i) => new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z)), camera);
/** The same of places in the world. */
export function frameAround(id: unknown, places: readonly THREE.Vector3[], camera: THREE.PerspectiveCamera): Frame | null {
  const frame: Frame = { id, left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
  for (const place of places) {
    corner.copy(place).applyMatrix4(camera.matrixWorldInverse);
    if (corner.z > -camera.near) return null;
    corner.applyMatrix4(camera.projectionMatrix);
    frame.left = Math.min(frame.left, corner.x);
    frame.right = Math.max(frame.right, corner.x);
    frame.bottom = Math.min(frame.bottom, corner.y);
    frame.top = Math.max(frame.top, corner.y);
  }
  return frame;
}
/** The smallest of them that a point is on. */
export function smallestAt(frames: readonly Frame[], { x, y }: Point): Frame | null {
  const area = ({ left, right, bottom, top }: Frame) => (right - left) * (top - bottom);
  return frames.filter(({ left, right, bottom, top }) => x > left && x < right && y > bottom && y < top).sort((one, other) => area(one) - area(other))[0] ?? null;
}
