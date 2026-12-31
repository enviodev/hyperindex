import { DraggedView } from "../engine/finger.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";

const degrees = Math.PI / 180;
/** Radians between the way ahead and what somebody looks at. The two numbers of a pair are for coming in and for leaving, so that nobody sits between them. */
const AHEAD = { in: 24 * degrees, out: 34 * degrees };
const BEHIND = { in: 130 * degrees, out: 110 * degrees };
/** A thing that is nearer to the way ahead than this only passes under an eye that rests. */
const MEANT = 11 * degrees;
/** Seconds that the eye is on a thing before the wagon goes there, and that it is on the way ahead before it goes on: so few that nobody waits, and enough for a head that only turns past it. */
const TAKES = { thing: 0.4, goingOn: 0.1 };
/** How fast the wagon notices where the eyes go, before it is sure that they mean it. */
const NOTICES = 4;
/** The wagon stands where a thing beside the line is so far to the side, and so many metres before it. */
const SEEN_FROM = { angle: 40 * degrees, least: 1.6, most: 5 };

/** What somebody looks at: how far it is from the way ahead, and the thing itself, in line space. */
export interface Looking {
  /** Radians, 0 straight ahead and more than a right angle for what is behind. */
  angle: number;
  thing: { x: number; z: number } | null;
  /** A finger has only just come down on something to read, and most likely stays. */
  isOnWords: boolean;
  /** The mouse is somewhere else, or a finger holds everything still. */
  isAtRest: boolean;
}
/** Up to a thing at `z`, best to `place`. Without one it stands as soon as it can, and comes back if the thing is behind it by then. */
export type Wish = { to: "on" } | { to: "back" } | { to: "stand" } | { to: "wait" } | { to: "thing"; z: number; place: number | null };

/** Where the wagon stands for a thing, in line space. */
export const beside = ({ x, z }: { x: number; z: number }): number => z + clamp(Math.abs(x) / Math.tan(SEEN_FROM.angle), SEEN_FROM.least, SEEN_FROM.most);

/** The wagon goes where somebody looks: on, back, or up to a thing, and it stands for whatever is beside it. Nobody who looks ahead ever waits for it, not even while they are told something. */
export class Steering {
  private looks: "ahead" | "aside" | "behind" = "ahead";
  /** Seconds that it has been so. */
  private since = 0;
  private thing: number | null = null;
  private onThingFor = 0;
  /** The eyes came to it from the front. Whoever turns round to something that is behind them already doesn't want to go there. */
  private wasAhead = false;
  /** What they looked at when their eyes left the way ahead. It is still what they mean once the wagon has rolled past it. */
  private meant: number | null = null;
  /** 0 to 1: how much of the driver is with something beside the line. The wagon goes slower by that, long before it is told to stand. */
  attention = 0;

  update(dt: number, looking: Looking): Wish {
    const { angle, thing, isAtRest, isOnWords } = looking;
    const from = thing ? MEANT : AHEAD.in;
    this.attention = approach(this.attention, isOnWords ? 1 : isAtRest ? 0 : smoothstep(from, AHEAD.out, angle), NOTICES, dt);
    const wish = this.wishOf(dt, looking);
    if (wish.to === "on" || wish.to === "back") this.meant = null;
    return wish;
  }
  private wishOf(dt: number, { angle, thing, isAtRest }: Looking): Wish {
    if (isAtRest) {
      this.since = this.onThingFor = 0;
      this.meant = thing?.z ?? null;
      return this.standing;
    }
    const looks = angle < (this.looks === "ahead" ? AHEAD.out : AHEAD.in) ? "ahead" : angle > (this.looks === "behind" ? BEHIND.out : BEHIND.in) ? "behind" : "aside";
    this.since = looks === this.looks ? this.since + dt : 0;
    this.looks = looks;
    const isSame = thing !== null && this.thing === thing.z;
    if (!isSame) this.wasAhead = angle < Math.PI / 2;
    this.onThingFor = isSame ? this.onThingFor + dt : 0;
    this.thing = thing?.z ?? null;
    const isMeant = thing !== null && angle > MEANT && this.onThingFor > TAKES.thing;
    if (isMeant && this.wasAhead) this.meant = thing.z;
    if (looks === "aside") return this.standing;
    if (isMeant && looks === "ahead") return { to: "thing", z: thing.z, place: beside(thing) };
    if (this.since < TAKES.goingOn) return { to: "wait" };
    return { to: looks === "ahead" ? "on" : "back" };
  }
  private get standing(): Wish {
    return this.meant === null ? { to: "stand" } : { to: "thing", z: this.meant, place: null };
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
