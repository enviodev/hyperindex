import * as THREE from "three";
import type { CardId } from "../../collapse/cards.ts";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { BroughtDown } from "../../ride/brought-down.ts";
import type { Ride } from "../../ride/ride.ts";
import type { Line } from "../../story/script.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Machine } from "../machines/machine.ts";

/** Something that is better done once at most. */
export interface Tempting extends Machine {
  /** How often somebody has done it: the second time, it all comes down. */
  readonly goes: number;
  /** Seconds since the second time. Null: not yet. */
  readonly since: number | null;
  /** There is nothing left to see but the cloth. Only for an ending without an entry in `smashes.ts`. */
  readonly isOver?: boolean;
  /** Whether it may be done now. */
  isOpen: boolean;
  /** The second to show for a second gone by, once somebody else sets the pace. */
  momentAt?: (since: number) => number;
}
interface Stands {
  hall: number;
  /** Metres into the hall. */
  into: number;
  side: -1 | 1;
  /** From the middle of the line. */
  x: number;
}

/** Metres ahead at which it is there, at which somebody mentions it, and at which the wagon stands to do it. Any earlier, and nobody can see yet what is meant. */
const IN_SIGHT = 40;
const MENTIONED = { from: 26, atLast: 18, to: 6 };
/** Metres ahead at which it moves once by itself, to show that it can be moved. */
const STIRS_AT = 9;
const STANDS_BEFORE = { wide: 2.75, narrow: 3.5 };
const BEHIND = 2;
/** Metres ahead at which it is too late to take hold of it: what falls would come down behind whoever is driving. */
const TOO_CLOSE = 1.6;
/** The wagon rolls past a little slower. It only stops for somebody who has taken hold of it. */
const ROLLS_PAST = { from: 11, at: 0.42, whileOffered: 0.2 };
const BRAKES_OVER = 3.5;
/** Seconds that the wagon still stands there after the hand has let go, and after the warning. */
const LINGERS = { after: 4, afterWarning: 9 };
const TRAY_TAKES_OVER = 14;
const BRAKE = "temptation";

/**
 * A toy beside the line with which a ride can be brought down. It has nothing to do with the job of the ride. The
 * first go does something small and is answered with a warning, and only a second one after that brings it all down.
 * Whoever leaves it alone rolls past.
 */
export abstract class Temptation {
  protected readonly ride: Ride;
  protected readonly machine: Tempting;
  /** Who breaks it. Null: the ending falls by itself. */
  protected broughtDown: BroughtDown | null = null;
  /** Where it stands, in line space. */
  protected readonly at: THREE.Vector3;
  private readonly card: CardId;
  /** A ride may have two of these. */
  private readonly brake: string;
  private readonly lines: { offer: Line; once: Line };
  private hasOffered = false;
  /** Somebody is still saying what it is, or waits for a turn to. */
  private isBeingOffered = false;
  private hasStirred = false;
  private isWarned = false;
  private hasWarned = false;
  private hasFallen = false;
  private isDown = false;
  private stays = 0;
  private isGlancing = false;

  constructor({ ride, machine, card, lines, stands: { hall, into, side, x }, brake = BRAKE }: { ride: Ride; machine: Tempting; card: CardId; lines: { offer: Line; once: Line }; stands: Stands; brake?: string }) {
    [this.ride, this.machine, this.card, this.lines] = [ride, machine, card, lines];
    this.brake = brake;
    this.at = new THREE.Vector3(side * x, 0, -(hall * HALL_LENGTH + into));
    machine.group.position.copy(this.at);
    machine.group.rotation.y = -side * 0.32;
    machine.group.visible = false;
    ride.scene.add(machine.group);
    for (const grip of machine.grips) ride.hands.add(grip);
  }

  /** While the ride loads. */
  async prepare(): Promise<this> {
    this.broughtDown = await BroughtDown.load(this.ride, this.card);
    if (this.broughtDown) this.machine.momentAt = this.broughtDown.momentAt;
    return this;
  }
  /** What becomes of the ride, every frame from the second go on. Whoever breaks it has moved already. */
  protected abstract fall(since: number, dt: number): void;
  /** What the driver turns to, in line space. */
  protected abstract get lookAt(): THREE.Vector3;

  /** After the hands. */
  update(dt: number): void {
    const { ride, machine } = this;
    const ahead = ride.z - this.at.z;
    machine.group.visible = ahead < IN_SIGHT && ahead > -BEHIND;
    this.mention(ahead);
    this.stir(ahead);
    machine.isOpen = ahead > TOO_CLOSE && (machine.goes === 0 || this.isWarned);
    if (machine.group.visible) machine.update(dt * (this.broughtDown?.paceAt(machine.since ?? 0) ?? 1));
    this.warn();
    this.hold(ahead, dt);
    if (machine.since === null) return;
    if (!this.hasFallen) {
      this.hasFallen = true;
      ride.services.talk.hush();
      this.broughtDown?.remember(this.card);
      ride.onFalling?.(this.card);
    }
    // Nobody else has anything to say while it comes down.
    if (ride.services.talk.busy) ride.services.talk.hush();
    this.broughtDown?.update(machine.since);
    this.fall(machine.since, dt);
    if (!(this.broughtDown ?? machine).isOver || this.isDown) return;
    this.isDown = true;
    ride.onCollapse?.(this.card);
  }
  private mention(ahead: number): void {
    const { talk } = this.ride.services;
    // It waits for whoever is talking, until it has to be said now or never.
    if (this.hasOffered || ahead > MENTIONED.from || ahead < MENTIONED.to || (talk.busy && ahead > MENTIONED.atLast)) return;
    this.hasOffered = true;
    // Before whatever else is waiting to be said, or it comes once the wagon is past.
    this.isBeingOffered = true;
    void (talk.busy ? talk.interject(this.lines.offer) : talk.say([this.lines.offer])).then(() => (this.isBeingOffered = false));
  }
  private stir(ahead: number): void {
    if (this.hasStirred || ahead > STIRS_AT || ahead < 0) return;
    this.hasStirred = true;
    const grip = this.machine.grips.find(({ enabled }) => enabled);
    if (grip && this.machine.goes === 0) this.ride.hands.stir(grip);
  }
  /** Nobody can do it again before they have heard what comes of it. */
  private warn(): void {
    if (this.hasWarned || this.machine.goes !== 1) return;
    this.hasWarned = true;
    const { talk } = this.ride.services;
    talk.hush();
    void talk.say([this.lines.once]).then(() => {
      this.isWarned = true;
      this.stays = LINGERS.afterWarning;
    });
  }
  private hold(ahead: number, dt: number): void {
    const { ride, machine } = this;
    const { held, claimed } = ride.hands;
    const isFalling = machine.since !== null;
    const isReached = machine.grips.some((grip) => grip === held || grip === claimed);
    this.stays = isReached ? LINGERS.after : this.stays - dt;
    // Whoever wants to get on may.
    if (ride.fast && !isReached) this.stays = 0;
    const isListening = this.hasWarned && !this.isWarned && !ride.fast;
    const isHeld = ahead > 0 && (isFalling || isListening || this.stays > 0);
    const before = ride.services.gfx.camera.aspect < 1 ? STANDS_BEFORE.narrow : STANDS_BEFORE.wide;
    if (isHeld) ride.brakes.set(this.brake, clamp((ahead - before) / BRAKES_OVER, 0, 1));
    else if (!ride.fast && ahead < ROLLS_PAST.from && ahead > 0) ride.brakes.set(this.brake, this.isBeingOffered ? ROLLS_PAST.whileOffered : ROLLS_PAST.at);
    else ride.brakes.delete(this.brake);
    const isGlancing = isHeld && ahead < before + BRAKES_OVER;
    if (isGlancing) ride.glanceAt = this.broughtDown?.lookAt ?? this.lookAt;
    else if (this.isGlancing) ride.glanceAt = null;
    this.isGlancing = isGlancing;
  }
  /** A warm light on it, or on what has become of it. The lamp is the tray's as soon as that is on its way. */
  protected light(level: number, dt: number, shines?: THREE.Vector3): void {
    const { ride, at } = this;
    if (!this.machine.group.visible || (ride.quests.stopAt !== null && ride.z - ride.quests.stopAt < TRAY_TAKES_OVER)) return;
    const [lamp] = ride.borrowedLights;
    lamp.color.set("#ffc27a");
    if (shines) lamp.position.copy(shines);
    else lamp.position.set(at.x - Math.sign(at.x) * 0.25, 1.75, at.z + 0.8);
    lamp.intensity = approach(lamp.intensity, level, 9, dt);
  }
  /** The wagon goes slower for it, or stands before it: no time to talk about anything else. */
  get isNear(): boolean {
    return this.ride.brakes.has(this.brake);
  }
  /** 0 to 1, for whoever has it right in front of them. */
  protected get near(): number {
    const ahead = this.ride.z - this.at.z;
    return (1 - smoothstep(5, 9, ahead)) * smoothstep(-BEHIND, 0, ahead);
  }
  /** 0 to 1, what is left of the wagon's lamp. It would burn a hole in whatever comes this close. */
  get torch(): number {
    return 1;
  }
  /** What is on the wagon's own television, in place of what usually is. */
  get everySign(): string | null {
    return null;
  }
  dispose(): void {
    this.broughtDown?.dispose();
    this.machine.dispose();
  }
}
