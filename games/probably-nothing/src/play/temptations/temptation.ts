import * as THREE from "three";
import type { CardId } from "../../collapse/cards.ts";
import { approach, smoothstep } from "../../engine/math.ts";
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

/** Metres ahead at which it is there. */
const IN_SIGHT = 40;
/** Metres ahead at which it moves once by itself, to show that it can be moved. */
const STIRS_AT = 9;
/** Metres ahead at which it doesn't wait any longer for whoever is speaking. */
const STIRS_ANYWAY_AT = 5.5;
/** Seconds that it moves for. */
const STIR_LASTS = 0.9;
/** Metres ahead at which the driver turns to it, and at which nobody speaks of anything else. */
const GLANCES_WITHIN = 6.5;
const NEAR = 11;
const BEHIND = 2;
/** Metres ahead between which the wagon goes slower, and the share of its speed that it keeps, or nobody could take hold of it in time. */
const SLOWS = { from: 8.4, to: 1.6 };
const PACE = 0.5;
/** Metres ahead at which it is too late to take hold of it: what falls would come down behind whoever is driving. */
const TOO_CLOSE = 1.6;
const TRAY_TAKES_OVER = 14;
/** Seconds that the wagon still stands there after the warning, for whoever wants to do it all the same. */
const THINKS_IT_OVER = 4;

/**
 * A toy beside the line with which a ride can be brought down. It has nothing to do with the job of the ride. The
 * first go does something small and is answered with a warning, and only a second one after that brings it all down.
 */
export abstract class Temptation {
  protected readonly ride: Ride;
  protected readonly machine: Tempting;
  /** Who breaks it. Null: the ending falls by itself. */
  protected broughtDown: BroughtDown | null = null;
  /** Where it stands, in line space. */
  protected readonly at: THREE.Vector3;
  private readonly card: CardId;
  private readonly lines: { offer: Line; once: Line };
  private hasStirred = false;
  private isWarned = false;
  /** Seconds since they have heard it. */
  private thoughtFor = 0;
  private hasWarned = false;
  private hasFallen = false;
  private isDown = false;
  private isGlancing = false;

  constructor({ ride, machine, card, lines, stands: { hall, into, side, x } }: { ride: Ride; machine: Tempting; card: CardId; lines: { offer: Line; once: Line }; stands: Stands }) {
    [this.ride, this.machine, this.card, this.lines] = [ride, machine, card, lines];
    this.at = new THREE.Vector3(side * x, 0, -(hall * HALL_LENGTH + into));
    machine.group.position.copy(this.at);
    machine.group.rotation.y = -side * 0.32;
    machine.group.visible = false;
    ride.scene.add(machine.group);
    // It ends the ride, so nobody does it who only wants to read what is written there.
    for (const grip of machine.grips) ride.hands.add(Object.assign(grip, { isLookedAt: true }));
  }

  /** While the ride loads. */
  async prepare(): Promise<this> {
    this.broughtDown = await BroughtDown.load(this.ride, this.card);
    if (this.broughtDown) this.machine.momentAt = this.broughtDown.momentAt;
    const { x, y, z } = this.lookAt;
    const hall = Math.floor(-z / HALL_LENGTH);
    // Whoever tempts them only does that to somebody who looks. Everybody else sees it stir.
    this.ride.told.add({ hall, about: [x, y, -z - hall * HALL_LENGTH], lines: [this.lines.offer] });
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
    this.stir(ahead);
    machine.isOpen = ahead > TOO_CLOSE && (machine.goes === 0 || this.isWarned);
    if (machine.group.visible) machine.update(dt * (this.broughtDown?.paceAt(machine.since ?? 0) ?? 1));
    this.warn();
    if (!this.hasWarned && !ride.fast && ahead > SLOWS.to && ahead < SLOWS.from) ride.brakes.set("near a temptation", PACE);
    else ride.brakes.delete("near a temptation");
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
  private stir(ahead: number): void {
    if (this.hasStirred || ahead > STIRS_AT || ahead < 0) return;
    const grip = this.machine.grips.find(({ enabled }) => enabled);
    // Whoever has done it knows that it can be done.
    if (this.machine.goes > 0) this.hasStirred = true;
    if (this.hasStirred || !grip || !this.ride.attention.asks({ kind: "stir", seconds: STIR_LASTS, isLastChance: ahead < STIRS_ANYWAY_AT })) return;
    this.ride.hands.stir(grip);
    this.hasStirred = true;
  }
  /** Nobody can do it again before they have heard what comes of it. */
  private warn(): void {
    if (this.hasWarned || this.machine.goes !== 1) return;
    this.hasWarned = true;
    const { talk } = this.ride.services;
    if (talk.saysOnlyOfThings) talk.hush();
    void talk.say([this.lines.once]).then(() => void (this.isWarned = true));
  }
  /** The wagon stands for whoever has taken hold of it, and for as long as something comes of that the driver looks there. */
  private hold(ahead: number, dt: number): void {
    const { ride, machine } = this;
    const { held, claimed } = ride.hands;
    const isFalling = machine.since !== null;
    const isHeld = machine.grips.some((grip) => grip === held);
    const isReached = isHeld || machine.grips.some((grip) => grip === claimed);
    if (this.isWarned) this.thoughtFor += dt;
    if (isFalling || isHeld) ride.stop();
    const isGlancing = ahead > 0 && ahead < GLANCES_WITHIN && (isFalling || isReached || (this.hasWarned && !this.isWarned));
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
  /** Somebody has done it once, and hears what comes of it. The wagon stands meanwhile, unless it is past already. */
  get isThoughtAbout(): boolean {
    const ahead = this.ride.z - this.at.z;
    return this.hasWarned && ahead > 0 && ahead < NEAR && this.thoughtFor < this.thinksItOver;
  }
  /** Somebody has done it a second time. */
  get isFalling(): boolean {
    return this.hasFallen;
  }
  /** It is right there: no time to talk about anything else. */
  get isNear(): boolean {
    const ahead = this.ride.z - this.at.z;
    return ahead > 0 && ahead < NEAR;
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
  protected get thinksItOver(): number {
    return THINKS_IT_OVER;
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
