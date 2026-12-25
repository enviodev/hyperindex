import * as THREE from "three";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { clamp } from "../engine/math.ts";
import type { PlaythingId } from "./masks.ts";

/** How a toy answers a hand. */
export interface Feel {
  /** Radians that it turns for a drag as long as the picture is high. What is heavy turns less than the hand moves. */
  gain: number;
  /** How stiffly it follows, in radians a second, and how much of the swing is lost: below 1 it goes past a little and comes back. */
  follows: number;
  settles: number;
  /** Seconds that it runs on once let go. */
  runsOn: number;
  /** How far a squeeze goes in, as a share of its height. */
  soft: number;
  madeOf: MadeOf;
  /** For its sounds. */
  kilograms: number;
}
const CLOTH: Feel = { gain: 5, follows: 17, settles: 0.42, runsOn: 0.5, soft: 0.16, madeOf: "felt", kilograms: 0.05 };
const CARD: Feel = { gain: 5, follows: 26, settles: 0.6, runsOn: 0.55, soft: 0.05, madeOf: "box", kilograms: 0.05 };
const HARD: Feel = { gain: 4.4, follows: 19, settles: 0.75, runsOn: 0.6, soft: 0.03, madeOf: "wood", kilograms: 0.3 };
/** Nearly nothing happens, slowly. */
const TUNGSTEN: Feel = { gain: 1.9, follows: 4.2, settles: 1, runsOn: 0.05, soft: 0, madeOf: "brass", kilograms: 19 };

export const FEELS: Record<PlaythingId, Feel> = {
  sock: { ...CLOTH, soft: 0.22, settles: 0.32 },
  fox: CARD,
  safe: { ...CARD, soft: 0.09, kilograms: 0.4 },
  horse: { ...CLOTH, soft: 0.1 },
  shoes: CLOTH,
  glasses: CARD,
  wool: { ...CLOTH, runsOn: 1.1 },
  scout: { ...CLOTH, follows: 9, settles: 0.8, soft: 0.14 },
  mug: { ...HARD, madeOf: "glass" },
  nobody: CLOTH,
  drive: { ...CLOTH, soft: 0.08, kilograms: 0.2 },
  keeper: { ...HARD, soft: 0.1 },
  aeroplane: { ...HARD, runsOn: 0.9 },
  cube: TUNGSTEN,
  cap: CLOTH,
  me: { ...HARD, madeOf: "glass", kilograms: 0.1 },
  squares: CARD,
  ghost: CLOTH,
  honey: CARD,
  dinosaur: CARD,
  toad: CARD,
  cow: CARD,
  owl: CARD,
  horn: CARD,
};

/** Seconds until something heavy that nobody holds up rolls back onto its foot. */
const HELD_UP_FOR = 2.4;
const MOST_TILT = 1.62;
/** Of the way it faces, and the seconds that it has to stay so. */
const SEEN = { cosine: 0.76, seconds: 0.5 };

/** How somebody holds a toy: round its own upright, and tipped to and from them. */
export class Turning {
  yaw = 0;
  tilt = 0;
  /** Radians a second, round its upright. Hair and loose ends follow it. */
  speed = 0;
  private readonly feel: Feel;
  private readonly isStill: boolean;
  private readonly goal = { yaw: 0, tilt: 0 };
  private readonly running = { yaw: 0, tilt: 0 };
  private tiltSpeed = 0;
  private leftFor = 0;
  private seenFor = 0;

  constructor(feel: Feel, isStill: boolean) {
    [this.feel, this.isStill] = [feel, isStill];
  }
  /** Dragged by this much, in heights of the picture. */
  drag(x: number, y: number, dt: number): void {
    const { goal, running, feel } = this;
    const [yaw, tilt] = [x * feel.gain, -y * feel.gain];
    goal.yaw += yaw;
    goal.tilt = clamp(goal.tilt + tilt, -MOST_TILT, MOST_TILT);
    this.leftFor = 0;
    if (this.isStill || dt <= 0) return;
    const share = 1 - Math.exp(-dt * 24);
    running.yaw += (yaw / dt - running.yaw) * share;
    running.tilt += (tilt / dt - running.tilt) * share;
  }
  /** Turned to there, by itself. Whichever way round is shorter. */
  turnTo(yaw: number, tilt: number): void {
    const round = Math.PI * 2;
    this.goal.yaw = yaw + Math.round((this.goal.yaw - yaw) / round) * round;
    this.goal.tilt = clamp(tilt, -MOST_TILT, MOST_TILT);
    this.running.yaw = this.running.tilt = this.leftFor = 0;
  }
  /** A quarter further, for whoever wants no motion. */
  quarter(yaw: number, tilt: number): void {
    const { goal } = this;
    goal.yaw = (Math.round(goal.yaw / (Math.PI / 2)) + yaw) * (Math.PI / 2);
    goal.tilt = clamp((Math.round(goal.tilt / (Math.PI / 2)) + tilt) * (Math.PI / 2), -MOST_TILT, MOST_TILT);
  }
  update(dt: number, isHeld: boolean): void {
    const { goal, running, feel } = this;
    this.leftFor = isHeld ? 0 : this.leftFor + dt;
    if (this.isStill) {
      [this.yaw, this.tilt] = [goal.yaw, goal.tilt];
      return;
    }
    if (!isHeld) {
      goal.yaw += running.yaw * dt;
      goal.tilt = clamp(goal.tilt + running.tilt * dt, -MOST_TILT, MOST_TILT);
      const left = Math.exp(-dt / feel.runsOn);
      running.yaw *= left;
      running.tilt *= left;
      if (feel === TUNGSTEN && this.leftFor > HELD_UP_FOR) goal.tilt *= Math.exp(-dt * 3);
    }
    const [stiff, loses] = [feel.follows ** 2, 2 * feel.settles * feel.follows];
    for (let left = dt; left > 1e-6; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120);
      this.speed += ((goal.yaw - this.yaw) * stiff - this.speed * loses) * step;
      this.tiltSpeed += ((goal.tilt - this.tilt) * stiff - this.tiltSpeed * loses) * step;
      this.yaw += this.speed * step;
      this.tilt += this.tiltSpeed * step;
    }
  }
  get turn(): THREE.Quaternion {
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(this.tilt, this.yaw, 0));
  }
  /** True once that side of it has faced somebody for as long as it takes to see it. */
  hasShown(side: readonly [number, number, number], dt: number): boolean {
    const isFacing = new THREE.Vector3(...side).normalize().applyQuaternion(this.turn).z > SEEN.cosine;
    this.seenFor = isFacing ? this.seenFor + dt : 0;
    return this.seenFor >= SEEN.seconds;
  }
}
/** How it has to be turned for that side to face somebody. */
export const facing = ([x, y, z]: readonly [number, number, number]): { yaw: number; tilt: number } => ({ yaw: x === 0 && z === 0 ? 0 : -Math.atan2(x, z), tilt: Math.atan2(y, Math.hypot(x, z)) });

/** Goes in when it is squeezed, and wobbles out again. */
export class Squeeze {
  /** Share of its height that it has lost. Less than nothing while it is taller. */
  in = 0;
  private speed = 0;
  update(dt: number, goal: number): void {
    for (let left = dt; left > 1e-6; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120);
      this.speed += ((goal - this.in) * 520 - this.speed * 13) * step;
      this.in = clamp(this.in + this.speed * step, -0.3, 0.4);
    }
  }
  kick(speed: number): void {
    this.speed += speed;
  }
}
