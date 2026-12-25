import * as THREE from "three";
import type { FoldedNote } from "../collapse/note.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { Aloud, BeforeEyes, type Holding, type Spot } from "./before-eyes.ts";
import { facing, type Feel, FEELS, Squeeze, Turning } from "./feel.ts";
import { noteAbout } from "./note-about.ts";
import { PaperTags, type TagPlace } from "./paper-tags.ts";
import { TOY_SIZE, type ToyModel } from "./toy-model.ts";
import type { Toy } from "./toys.ts";

/** What is written on the tags. */
export const IN_HAND = { turn: "Turn it round", turnBack: "Turn it back", card: "Its card", keep: "Keep it", putBack: "Put it back" } as const;

const SECONDS = { comes: 0.7, goes: 0.6, wriggles: 0.8 };
/** Nobody has touched it for this long: it looks round by itself, once, as far as this. */
const PEEKS = { after: 6, lasts: 1.6, far: 1.1 };
const TAP = { seconds: 0.35, across: 0.025 };
/** Heights of the picture that a sock has to be rubbed before it can't help it. */
const TICKLES_AT = 0.42;
const KEYS = { turn: 2.6, tilt: 1.9 };

export interface HandLayout {
  /** `size` is of a toy as high as `TOY_SIZE`, and `room` how far one may reach from there. */
  toy: Spot & { size: number; room: number };
  /** The first, one on each side of it, and one over them. */
  tags: readonly [TagPlace, TagPlace, TagPlace, TagPlace];
}
/** In heights of the picture, from its middle. */
export function handLayout(aspect: number): HandLayout {
  if (aspect < 0.8) {
    const wide = Math.min(aspect * 0.94, 0.62);
    const half = { y: -0.428, width: wide * 0.47, height: 0.076, letters: 0.034 };
    return {
      toy: { x: 0, y: 0.08, size: Math.min(0.52, aspect * 0.92), room: aspect * 0.55 },
      tags: [{ x: 0, y: -0.345, width: wide * 0.94, height: 0.075, letters: 0.042 }, { ...half, x: -wide * 0.245 }, { ...half, x: wide * 0.245 }, { x: 0, y: -0.265, width: wide * 0.62, height: 0.066, letters: 0.032 }],
    };
  }
  const each = Math.min(0.42, (aspect * 0.94) / 3 - 0.02);
  const side = { y: -0.415, width: each * 0.84, height: 0.074, letters: 0.044 };
  return {
    toy: { x: 0, y: 0.085, size: 0.66, room: 0.44 },
    tags: [{ x: 0, y: -0.415, width: each, height: 0.088, letters: 0.05 }, { ...side, x: -each - 0.02 }, { ...side, x: each + 0.02 }, { x: 0, y: -0.322, width: each * 0.9, height: 0.074, letters: 0.042 }],
  };
}

/** Held up to be looked at, turned, squeezed and tapped, with its secret and its card. */
export class ToyInHand {
  private readonly holding: Holding;
  private readonly toy: Toy;
  private readonly model: ToyModel;
  private readonly home: () => THREE.Matrix4;
  private readonly canBeKept: boolean;
  private readonly alsoDo: { text: string; press(): void } | null;
  private readonly before: BeforeEyes;
  private readonly layout: HandLayout;
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly feel: Feel;
  private readonly turning: Turning;
  private readonly squeeze = new Squeeze();
  private readonly isStill: boolean;
  /** Where its middle is, in its own space. */
  private readonly middle: THREE.Vector3;
  private readonly reach: number;
  private age = 0;
  private goingFor: number | null = null;
  private untouched = 0;
  private wasTurnedByKey = false;
  private hasPeeked = false;
  private hasLanded = false;
  private isTurnedRound = false;
  private drag: { at: Spot; seconds: number; across: number; isOnIt: boolean } | null = null;
  private hasFoundSecret = false;
  private rubbed = 0;
  private laughsFor: number | null = null;
  private laughed = 0;
  private clicked = 0;
  /** Drawn while the toy is looked at, so that nobody waits for it. */
  private drawing: Promise<FoldedNote> | null = null;
  private note: FoldedNote | null = null;
  private wantsNote = false;
  private hasKept = false;
  private isDisposed = false;

  /** Whoever loaded `model` frees it, once this is disposed of. `home` is where it lies, in the space of the scene: it hops out of there, and goes back there or wherever that is by then. One that can be kept goes to whoever took it instead. */
  constructor({ holding, toy, model, home, canBeKept = false, alsoDo }: { holding: Holding; toy: Toy; model: ToyModel; home: () => THREE.Matrix4; canBeKept?: boolean; /** Something else that can be done with this one. */ alsoDo?: { text: string; press(): void } }) {
    [this.holding, this.toy, this.model, this.home, this.canBeKept, this.alsoDo] = [holding, toy, model, home, canBeKept, alsoDo ?? null];
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.layout = handLayout(this.before.aspect);
    this.feel = FEELS[toy.id];
    this.turning = new Turning(this.feel, this.isStill);
    const box = new THREE.Box3().setFromObject(model.group);
    // It may be somewhere already.
    model.group.updateWorldMatrix(true, true);
    box.applyMatrix4(model.group.matrixWorld.clone().invert());
    this.middle = box.getCenter(new THREE.Vector3());
    this.reach = box.getSize(new THREE.Vector3()).length() / 2;
    this.before.group.add(model.group);
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: toy.name });
    this.hangTags();
    this.aloud.say(`${toy.name}. ${toy.looks}`);
    if (this.isHeavy) holding.audio.creak(0.7);
    else holding.audio.pop(this.feel.madeOf === "felt" ? 0.85 : 1.1);
    this.pose();
  }
  private get isHeavy(): boolean {
    return this.feel.kilograms > 5;
  }
  // ---- Its tags ----

  private hangTags(): void {
    const { layout: { tags: [first, left, right, over] }, alsoDo, canBeKept } = this;
    const putBack = { text: IN_HAND.putBack, press: () => this.putAway() };
    const above = canBeKept ? putBack : alsoDo;
    this.tags.hang([
      { ...(canBeKept ? { text: IN_HAND.keep, press: () => this.keep() } : putBack), at: first, isFirst: true },
      { text: this.isTurnedRound ? IN_HAND.turnBack : IN_HAND.turn, at: left, press: () => this.turnRound() },
      { text: IN_HAND.card, at: right, press: () => void this.showCard() },
      ...(above ? [{ ...above, at: over }] : []),
    ]);
  }
  private turnRound(): void {
    this.isTurnedRound = !this.isTurnedRound;
    const side = this.isTurnedRound ? facing(this.toy.secret.faces) : { yaw: 0, tilt: 0 };
    this.turning.turnTo(side.yaw, side.tilt);
    this.untouched = 0;
    if (this.isHeavy) this.holding.audio.creak(1.2);
    else this.brushPast(1.4);
    this.hangTags();
  }
  private async showCard(): Promise<void> {
    if (this.wantsNote) return;
    this.wantsNote = true;
    const { toy, holding } = this;
    const note = await (this.drawing ?? noteAbout(toy.id, holding));
    this.drawing = null;
    if (this.isDisposed || this.goingFor !== null) return;
    this.note = note;
    await note.open();
    this.note = null;
    this.wantsNote = false;
    this.untouched = 0;
    // What was pressed on the note isn't for the toy behind it.
    holding.input.releaseAll();
  }

  // ---- The hand ----

  /** Whoever took it has it from now on. */
  get isKept(): boolean {
    return this.hasKept;
  }
  private keep(): void {
    this.hasKept = this.goingFor === null || this.hasKept;
    this.putAway();
  }
  /** Back to where it lives. Again before it is there does no harm. */
  putAway(): void {
    if (this.goingFor !== null) return;
    this.goingFor = 0;
    this.holding.audio.pop(0.8, 0.7);
  }
  get isGone(): boolean {
    return this.goingFor !== null && this.goingFor >= (this.isStill ? 0 : SECONDS.goes);
  }
  /** Its own noise against a hand. */
  private brushPast(speed: number): void {
    const { audio } = this.holding;
    if (this.isHeavy) audio.roll(0.25, 0.6);
    else audio.impact(this.feel.kilograms, speed, this.feel.madeOf);
  }
  private get spot(): Spot & { size: number } {
    const { x, y, size, room } = this.layout.toy;
    // Some of them have a horn, or a leg that is let down.
    return { x, y, size: Math.min(size, (room * TOY_SIZE) / this.reach) };
  }
  private isOnIt({ x, y }: Spot): boolean {
    const { spot } = this;
    return Math.hypot(x - spot.x, y - spot.y) < Math.max(0.045, (this.reach / TOY_SIZE) * spot.size * 0.95);
  }
  private useHand(dt: number): void {
    const { holding: { input }, turning, before } = this;
    const { keys } = input;
    const at = before.pointer;
    const by = (one: string[], other: string[]) => Number(one.some((key) => keys.has(key))) - Number(other.some((key) => keys.has(key)));
    const [aside, upwards] = [by(["ArrowRight", "KeyD"], ["ArrowLeft", "KeyA"]), by(["ArrowUp", "KeyW"], ["ArrowDown", "KeyS"])];
    if (aside || upwards) {
      this.untouched = 0;
      if (!this.isStill) turning.drag((aside * KEYS.turn * dt) / 5, (upwards * KEYS.tilt * dt) / 5, dt);
      else if (!this.wasTurnedByKey) turning.quarter(aside, -upwards);
    }
    this.wasTurnedByKey = Boolean(aside || upwards);
    if (input.justPressed("fast")) this.tap();
    if (input.justPressed("skip")) void this.showCard();
    if (input.justPressed("pause")) this.putAway();
    if (input.justPressed("press") && !this.tags.isUnderPointer) this.drag = { at, seconds: 0, across: 0, isOnIt: this.isOnIt(at) };
    const { drag } = this;
    if (drag) {
      this.untouched = 0;
      const [x, y] = [at.x - drag.at.x, at.y - drag.at.y];
      drag.seconds += dt;
      drag.across += Math.hypot(x, y);
      turning.drag(x, y, dt);
      if (drag.isOnIt || this.isOnIt(at)) this.rub(Math.hypot(x, y));
      drag.at = at;
      if (!input.held.has("press")) {
        this.drag = null;
        if (drag.isOnIt && drag.seconds < TAP.seconds && drag.across < TAP.across && !input.wasInterrupted) this.tap();
      }
    }
    turning.update(dt, this.drag !== null);
    // One soft noise for every eighth of the way round.
    const eighth = Math.round(turning.yaw / (Math.PI / 4));
    if (eighth !== this.clicked && Math.abs(turning.speed) > 0.6) this.brushPast(clamp(Math.abs(turning.speed) * 0.18, 0.4, 1.8));
    this.clicked = eighth;
  }
  private tap(): void {
    const { model, holding: { audio, gfx }, feel, squeeze } = this;
    this.untouched = 0;
    model.trick?.();
    if (this.isHeavy) {
      audio.stomp(0.7);
      gfx.dip(0.5);
      this.tags.hop();
      return;
    }
    if (!this.isStill) squeeze.kick(feel.soft * 22);
    audio.impact(feel.kilograms, 3, feel.madeOf);
    if (this.toy.id === "sock") this.laugh();
  }

  // ---- What only one of them does ----

  private rub(across: number): void {
    if (this.toy.id !== "sock") return;
    this.rubbed += across;
    if (this.rubbed > TICKLES_AT && this.laughsFor === null) this.laugh();
  }
  /** It can't help it. More each time, and then it needs a breath. */
  private laugh(): void {
    if (this.laughsFor !== null) return;
    this.rubbed = 0;
    this.laughsFor = 0;
    const { audio } = this.holding;
    const giggles = 3 + (this.laughed++ % 3) * 2;
    for (let i = 0; i < giggles; i++) setTimeout(() => !this.isDisposed && audio.squeak(1.45 + (i % 2) * 0.28 + i * 0.05, 0.5 + 0.4 * (i / giggles)), i * 105);
  }

  // ---- Every frame ----

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { before, isStill, feel } = this;
    before.update();
    this.age += dt;
    this.untouched += dt;
    if (this.goingFor !== null) this.goingFor += dt;
    const isHere = this.age > (isStill ? 0 : SECONDS.comes) && this.goingFor === null && this.note === null;
    if (isHere && !this.hasLanded) this.land();
    if (this.note === null) this.tags.update(dt);
    if (isHere) this.useHand(dt);
    this.lookRound();
    if (isHere) this.noticeSecret(dt);
    if (this.laughsFor !== null) {
      this.laughsFor += dt;
      if (!isStill && this.drag === null) this.squeeze.kick(Math.sin(this.laughsFor * 58) * 0.9);
      if (this.laughsFor > SECONDS.wriggles + 0.5) this.laughsFor = null;
    }
    if (!isStill) this.squeeze.update(dt, this.drag?.isOnIt ? feel.soft : 0);
    this.model.update?.(dt);
    this.pose();
  }
  private land(): void {
    this.hasLanded = true;
    const { holding, toy } = this;
    this.drawing = noteAbout(toy.id, holding);
    const { audio, gfx } = holding;
    if (!this.isHeavy) return void (this.isStill || this.squeeze.kick(this.feel.soft * 14));
    // It came up a little too easily, and then it is as heavy as it is.
    audio.stomp(1, 0.9);
    gfx.dip(1);
    this.tags.hop();
  }
  private lookRound(): void {
    if (this.hasPeeked || this.isStill || this.hasFoundSecret || this.untouched < PEEKS.after) return;
    if (this.untouched > PEEKS.after + PEEKS.lasts) {
      this.hasPeeked = true;
      this.turning.turnTo(0, 0);
    } else if (!this.isTurnedRound) this.turning.turnTo(PEEKS.far, 0);
  }
  private noticeSecret(dt: number): void {
    const { toy } = this;
    if (this.hasFoundSecret || !this.turning.hasShown(toy.secret.faces, dt)) return;
    this.hasFoundSecret = true;
    this.holding.audio.bell(0.6);
    this.aloud.say(toy.secret.says);
  }

  private pose(): void {
    const { model: { group }, spot, turning, squeeze, isStill, before } = this;
    const scale = spot.size / TOY_SIZE;
    const laugh = this.laughsFor !== null && !isStill ? Math.sin(this.laughsFor * 40) * 0.16 * Math.max(0, 1 - this.laughsFor / SECONDS.wriggles) : 0;
    const swing = isStill ? 0 : clamp(-turning.speed * (0.02 + this.feel.soft * 0.12), -0.3, 0.3);
    const breath = isStill || this.isHeavy ? 0 : Math.sin(this.age * 1.7);
    // Never quite straight at them, so that it is a thing and not a picture of one.
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, breath * 0.05, laugh + swing * 0.35 + breath * 0.012)).multiply(turning.turn);
    const size = new THREE.Vector3(1 + squeeze.in * 0.55, 1 - squeeze.in, 1 + squeeze.in * 0.55).multiplyScalar(scale);
    // What is heavy hangs low, and sinks a bit more as one looks.
    const low = this.isHeavy ? 0.09 * (isStill ? 1 : smoothstep(0, 0.12, this.age - SECONDS.comes)) : 0;
    const at = new THREE.Vector3(spot.x, spot.y - low + breath * 0.004 + (laugh ? Math.abs(laugh) * 0.08 : 0), 0).sub(this.middle.clone().multiply(size).applyQuaternion(turn));
    const away = this.goingFor === null ? 1 - this.along(this.age, SECONDS.comes) : this.along(this.goingFor, SECONDS.goes);
    if (away > 0) {
      const [from, faced, was] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
      before.fromScene(this.home()).decompose(from, faced, was);
      // Into the lap of whoever has it now.
      if (this.hasKept) from.set(0, -0.75, 0);
      at.lerp(from, away).y += Math.sin(away * Math.PI) * (this.isHeavy ? 0.02 : 0.1);
      turn.slerp(faced, away);
      size.lerp(was, away);
    }
    group.position.copy(at);
    group.quaternion.copy(turn);
    group.scale.copy(size);
  }
  private along(seconds: number, of: number): number {
    return this.isStill ? 1 : smoothstep(0, 1, seconds / of);
  }
  dispose(): void {
    this.isDisposed = true;
    this.model.group.removeFromParent();
    this.model.group.scale.setScalar(1);
    this.note?.remove();
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}
