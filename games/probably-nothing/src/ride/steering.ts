import { DraggedView } from "../engine/finger.ts";
import { approach, clamp } from "../engine/math.ts";

const degrees = Math.PI / 180;
/** Radians between the way ahead and what somebody looks at. The two numbers of a pair are for coming in and for leaving, so that nobody sits between them. */
const AHEAD = { in: 24 * degrees, out: 34 * degrees };
const BEHIND = { in: 130 * degrees, out: 110 * degrees };
/** A thing that is nearer to the way ahead than this only passes under an eye that rests. */
const MEANT = 11 * degrees;
/** Seconds that the eye is on a thing before the wagon goes there, and that it is on the way ahead before it goes on: from anywhere, and once all has been said at a place worth seeing. */
const TAKES = { thing: 0.4, goingOn: 0.3, leaving: 2.2 };
/** The wagon stands where a thing beside the line is so far to the side, and so many metres before it. */
const SEEN_FROM = { angle: 40 * degrees, least: 1.6, most: 5 };

/** What somebody looks at: how far it is from the way ahead, and the thing itself, in line space. */
export interface Looking {
  /** Radians, 0 straight ahead and more than a right angle for what is behind. */
  angle: number;
  thing: { x: number; z: number } | null;
  /** The wagon itself, or nothing at all: the mouse is somewhere else, or a finger holds everything still. */
  isAtRest: boolean;
}
export interface Standing {
  /** The wagon has come to something worth seeing. */
  isAtStop: boolean;
  /** Somebody speaks. */
  isTold: boolean;
}
export type Wish = { to: "on" } | { to: "back" } | { to: "stand" } | { to: "wait" } | { to: "thing"; z: number };

/** Where the wagon stands for a thing, in line space. */
export const beside = ({ x, z }: { x: number; z: number }): number => z + clamp(Math.abs(x) / Math.tan(SEEN_FROM.angle), SEEN_FROM.least, SEEN_FROM.most);

/** The wagon goes where somebody looks: on, back, or up to a thing, and it stands for whatever is beside it. */
export class Steering {
  private looks: "ahead" | "aside" | "behind" = "ahead";
  /** Seconds that it has been so. */
  private since = 0;
  private wasAtStop = false;
  private thing: number | null = null;
  private onThingFor = 0;

  update(dt: number, { angle, thing, isAtRest }: Looking, { isAtStop, isTold }: Standing): Wish {
    if (isAtRest) {
      this.since = this.onThingFor = 0;
      return { to: "stand" };
    }
    const looks = angle < (this.looks === "ahead" ? AHEAD.out : AHEAD.in) ? "ahead" : angle > (this.looks === "behind" ? BEHIND.out : BEHIND.in) ? "behind" : "aside";
    // The time that somebody has for a place begins when they get there.
    const isArriving = isAtStop && !this.wasAtStop;
    this.wasAtStop = isAtStop;
    this.since = looks === this.looks && !(isAtStop && isTold) && !isArriving ? this.since + dt : 0;
    this.looks = looks;
    const isSame = thing !== null && this.thing === thing.z;
    this.onThingFor = isSame ? this.onThingFor + dt : 0;
    this.thing = thing?.z ?? null;
    if (thing && looks === "ahead" && angle > MEANT && this.onThingFor > TAKES.thing) return { to: "thing", z: beside(thing) };
    if (looks === "aside") return { to: "stand" };
    if (this.since < (isAtStop && looks === "ahead" ? TAKES.leaving : TAKES.goingOn)) return { to: "wait" };
    return { to: looks === "ahead" ? "on" : "back" };
  }
}

/** Shares of half the picture: a mouse that is further out than this turns the head on and on. */
const EDGE = 0.8;
/** Further out than this it does so over anything: whatever rolls along at the edge of the picture would hold the head for ever. */
const VERY_EDGE = 0.96;
/** Radians a second at the very edge. */
const TURNS = 1.9;
/** Radians up and down. */
const NODS = 0.5;
/** Whoever looks about straight ahead means straight ahead. */
const STRAIGHTENS = { within: 20 * degrees, rate: 1.5 };
const FACES_AHEAD = 4;
const wrapped = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export interface Turn {
  /** Where the pointer is, -1 to 1 on both axes. */
  pointer: { x: number; y: number };
  /** A finger that isn't busy with anything drags the picture round. */
  isDragging: boolean;
  /** A mouse turns the head from the edge. */
  isByMouse: boolean;
  /** It is on something to press or to read, which would be gone if the head turned. */
  isOnThing: boolean;
  /** Radians from the middle of the picture to its side, and to its top. */
  half: { x: number; y: number };
  /** Something wants all of the eyes: they come back to the way ahead. */
  isLed: boolean;
  /** Where the picture looks now, which is where a finger takes hold of it. */
  looks: { yaw: number; pitch: number };
  /** The way ahead goes by, or a mouse looks along it. A finger that has turned to something a little beside it, standing, means that. */
  isRolling: boolean;
}
/** How far somebody has turned round, all the way if they like. Left is more than nothing. */
export class Head {
  yaw = 0;
  pitch = 0;
  private readonly view = new DraggedView();
  private wasDragging = false;

  /** A finger turns it, or has just done so. */
  get isDragged(): boolean {
    return this.view.isMoving;
  }
  update(dt: number, { pointer, isDragging, isByMouse, isOnThing, half, isLed, looks, isRolling }: Turn): void {
    const takesHold = isDragging && !this.wasDragging;
    this.wasDragging = isDragging;
    if (isLed) {
      this.yaw = approach(this.yaw, 0, FACES_AHEAD, dt);
      this.pitch = approach(this.pitch, 0, FACES_AHEAD, dt);
      this.view.stop();
      return;
    }
    if (takesHold) [this.yaw, this.pitch] = [looks.yaw, looks.pitch];
    const { left, up } = this.view.update(dt, isDragging ? pointer : null, half);
    this.yaw = wrapped(this.yaw + left);
    this.pitch = clamp(this.pitch + up, -NODS, NODS);
    if (this.isDragged) return;
    const past = isByMouse && (!isOnThing || Math.abs(pointer.x) > VERY_EDGE) ? Math.max(0, Math.abs(pointer.x) - EDGE) / (1 - EDGE) : 0;
    this.yaw = wrapped(this.yaw - Math.sign(pointer.x) * past * TURNS * dt);
    if (!isRolling || past > 0 || Math.abs(this.yaw) > STRAIGHTENS.within) return;
    this.yaw = approach(this.yaw, 0, STRAIGHTENS.rate, dt);
    this.pitch = approach(this.pitch, 0, STRAIGHTENS.rate, dt);
  }
}
