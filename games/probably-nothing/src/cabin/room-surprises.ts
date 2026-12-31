import * as THREE from "three";
import { Hand, INK } from "../desktop/hand.ts";
import type { GameAudio } from "../engine/audio.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { FRIDGE_STANDS } from "./floor-plan.ts";
import { board, buttonShape, cord, PAINT, plain, put, turned, Workbench } from "../world/workshop.ts";

// Things in the room that do something small and silly when they are pressed. None of them says a word, and nobody has to touch any of them.

type Sounds = Pick<GameAudio, "creak" | "clunk" | "squeak" | "pop" | "boing" | "tear" | "thump" | "tock">;

/** One of them. A press starts its act, and it is over by itself. */
export abstract class Surprise {
  readonly group = new THREE.Group();
  /** What lights up under the pointer, and what a press has to be on. */
  abstract readonly handle: THREE.Object3D;
  /** Seconds that the act now takes. */
  protected abstract readonly seconds: number;
  protected readonly sounds: Sounds;
  private readonly isCalm: () => boolean;
  /** Seconds since it was pressed. */
  private since = Infinity;
  /** What it does by itself, so that somebody wonders what is in there. Never enough for it to be seen. */
  abstract readonly hints: { readonly seconds: number; readonly cues: readonly (readonly [at: number, sound: () => void])[] };
  private hinted = 0;
  /** How far the hint has moved it, and how far that was when it was pressed: from there its act begins. */
  protected stirred = 0;

  constructor(sounds: Sounds, isCalm: () => boolean) {
    this.sounds = sounds;
    this.isCalm = isCalm;
  }
  get isResting(): boolean {
    return this.since >= this.seconds;
  }
  press(): void {
    if (!this.isResting) return;
    const { stirred } = this;
    this.settle();
    this.stirred = stirred;
    this.begin();
    this.since = 0;
    this.pose();
  }
  update(dt: number): void {
    if (this.isResting) return;
    const before = this.since;
    this.since = Math.min(this.seconds, before + dt);
    for (const [at, sound] of this.cues) if (before < at && this.since >= at) sound();
    this.pose();
    if (this.isResting) {
      this.stirred = 0;
      this.end();
    }
  }
  /** A share of its hint, from 0 to 1. At both ends it is as if nothing had been. */
  hint(share: number): void {
    if (!this.isResting) return;
    const { seconds, cues } = this.hints;
    const [before, now] = [this.hinted * seconds, share * seconds];
    for (const [at, sound] of cues) if (before < at && now >= at) sound();
    this.hinted = share >= 1 ? 0 : share;
    this.stirred = this.stirAt(this.hinted * seconds);
    this.show(this.stirred);
  }
  /** As it stands when nothing moves it, for as long as somebody looks for what is under a finger: nothing slips away from under one. The next share of the hint goes on from where it was. */
  settle(): void {
    if (this.isResting && this.stirred !== 0) this.show(0);
  }
  /** 0 before the one moment and 1 after the other. Whoever wants less movement sees only how it ends. */
  protected part(from: number, to: number): number {
    return this.isCalm() ? Number(this.since >= from) : smoothstep(from, to, this.since);
  }
  /** Back and forth between those moments. Not at all for whoever wants less movement. */
  protected wag(from: number, to: number, often: number): number {
    return this.isCalm() || this.since <= from || this.since >= to ? 0 : Math.sin(((this.since - from) / (to - from)) * Math.PI * 2 * often);
  }
  protected isBetween(from: number, to: number): boolean {
    return this.since >= from && this.since < to;
  }
  protected abstract readonly cues: readonly (readonly [at: number, sound: () => void])[];
  protected begin(): void {}
  protected end(): void {}
  protected abstract pose(): void;
  /** How far a hint has moved it by then, and what that looks like. */
  protected abstract stirAt(seconds: number): number;
  protected abstract show(stirred: number): void;
}
/** Up and down again between those moments, and nothing before and after. */
const push = (from: number, to: number, seconds: number): number => Math.sin(clamp((seconds - from) / (to - from), 0, 1) * Math.PI);

/** Two black eyes a little apart, or two that are shut. They look along z. */
async function eyes(apart: number, size: number): Promise<{ group: THREE.Group; open: THREE.Group; shut: THREE.Group }> {
  const awake = new Workbench("eyes-open");
  const asleep = new Workbench("eyes-shut");
  for (const x of [-apart / 2, apart / 2]) {
    awake.add("gloss", put(plain(new THREE.SphereGeometry(size, 18, 14)), x, 0, 0), INK.ink).add("gloss", put(plain(new THREE.SphereGeometry(size * 0.34, 10, 8)), x + size * 0.35, size * 0.4, size * 0.8), "#ffffff");
    asleep.add("gloss", cord([[x - size, 0, 0], [x, -size * 0.75, size * 0.4], [x + size, 0, 0]], size * 0.22, 12), INK.ink);
  }
  const [open, shut] = await Promise.all([awake.glue(), asleep.glue()]);
  return { group: new THREE.Group().add(open, shut), open, shut };
}
const ball = (radius: number, [x, y, z]: readonly [number, number, number], [wide, high, deep]: readonly [number, number, number] = [1, 1, 1]) => put(plain(new THREE.SphereGeometry(radius, 26, 20).scale(wide, high, deep)), x, y, z);

/** The top drawer on the right, which has never shut. A mouse sleeps there in a sock, and would like its blanket back. */
export class SockDrawer extends Surprise {
  readonly handle: THREE.Object3D;
  protected readonly seconds = 4.2;
  protected readonly cues = [[0.01, () => this.sounds.creak(0.4)], [1.7, () => this.sounds.squeak(0.8, 0.5)], [3.5, () => this.sounds.creak(0.3)], [4.1, () => this.sounds.clunk(0.4)]] as const;
  /** By a finger's width, and back. */
  readonly hints = { seconds: 1.15, cues: [[0.01, () => this.sounds.creak(0.4, 0.4)]] } as const;
  private readonly blanket: THREE.Group;
  private readonly mouse: THREE.Group;
  private readonly look: { open: THREE.Group; shut: THREE.Group };

  static async load(sounds: Sounds, isCalm: () => boolean): Promise<SockDrawer> {
    const box = new Workbench("sock-drawer").add("paint", put(board(0.4, 0.19, 0.03, 0.012), 0, 0, 0.05), PAINT.cream, 0.55).add("gloss", put(buttonShape().scale(0.06, 0.09, 0.06), 0, 0, 0.065, { tilt: Math.PI / 2 }), PAINT.teal);
    box.add("wood", put(board(0.37, 0.012, 0.36, 0.004), 0, -0.08, -0.14)).add("wood", put(board(0.37, 0.13, 0.012, 0.004), 0, -0.02, -0.32));
    for (const x of [-0.18, 0.18]) box.add("wood", put(board(0.012, 0.13, 0.36, 0.004), x, -0.02, -0.14));
    // The toe of the sock is to the wall, and the head on a pillow at the front.
    const fur = "#c98f5f";
    const mouse = new Workbench("mouse-in-a-sock").add("knit", ball(0.055, [0, -0.004, -0.075], [1.1, 0.75, 1.5]), PAINT.orange).add("felt", ball(0.06, [0, 0, 0.022], [1.05, 0.82, 1]), fur).add("gloss", ball(0.011, [0, 0.004, 0.086], [1.2, 0.9, 1]), PAINT.pink);
    for (const z of [-0.035, -0.08]) mouse.add("knit", put(plain(new THREE.TorusGeometry(0.056, 0.01, 10, 26).scale(1, 0.76, 1)), 0, -0.002, z), PAINT.cream);
    for (const x of [-0.05, 0.05]) mouse.add("felt", ball(0.034, [x, 0.048, 0.004], [1, 1, 0.4]), fur).add("felt", ball(0.024, [x, 0.049, 0.012], [1, 1, 0.35]), PAINT.pink);
    const cushion = new Workbench("sock-pillow").add("felt", ball(0.075, [0, -0.045, -0.02], [1.6, 0.4, 0.8]), "#fff6e2");
    const cover = new Workbench("sock-blanket").add("felt", ball(0.1, [0, -0.02, 0], [1.35, 0.52, 1.15]), PAINT.blue).add("felt", put(turned(0.02, 0.02, 0.22, 16), 0, 0.012, 0.088, { lean: Math.PI / 2 }), "#fff6e2");
    const [drawer, body, pillow, blanket, face] = await Promise.all([box.glue(), mouse.glue(), cushion.glue(), cover.glue(), eyes(0.05, 0.0115)]);
    return new SockDrawer(sounds, isCalm, { drawer, body, pillow, blanket, face });
  }
  private constructor(sounds: Sounds, isCalm: () => boolean, { drawer, body, pillow, blanket, face }: { drawer: THREE.Group; body: THREE.Group; pillow: THREE.Group; blanket: THREE.Group; face: Awaited<ReturnType<typeof eyes>> }) {
    super(sounds, isCalm);
    this.handle = drawer;
    this.look = face;
    this.blanket = blanket;
    this.mouse = new THREE.Group();
    // Tipped towards whoever looks down on it.
    face.group.position.set(0, 0.02, 0.07);
    face.group.rotation.x = -0.4;
    this.mouse.add(body, face.group);
    this.group.add(drawer, pillow, this.mouse, blanket);
    this.pose();
  }
  protected stirAt(seconds: number): number {
    return 0.03 * (smoothstep(0, 0.4, seconds) - smoothstep(0.9, 1.15, seconds));
  }
  protected show(stirred: number): void {
    this.group.position.z = this.shutAt + stirred;
  }
  protected pose(): void {
    const isOut = this.part(0, 0.5) - this.part(3.5, 4.1);
    this.show(Math.max(0.26 * isOut, this.isBetween(0, 0.5) ? this.stirred : 0));
    const isAwake = this.isBetween(1, 2.9);
    this.look.open.visible = isAwake;
    this.look.shut.visible = !isAwake;
    // It sits up and looks over the edge at whoever that is.
    const isUp = this.part(0.7, 1) - this.part(2.6, 2.9);
    this.mouse.position.set(0, -0.005 + 0.105 * isUp, -0.06 - 0.01 * isUp);
    this.mouse.rotation.set(-0.55 * isUp, 0, this.wag(1, 1.7, 1.5) * 0.12);
    this.blanket.position.set(0, 0.02, -0.235 + 0.115 * this.part(1.7, 2.3));
  }
  /** Where it is in the desk when it is as shut as it goes. */
  get shutAt(): number {
    return 0.425;
  }
}

/** A yellow button. First a glove waves, then two of them shake hands, and then they have had enough of it. */
export class GloveButton extends Surprise {
  readonly handle: THREE.Object3D;
  /** 0 is the first act. */
  private act = 2;
  /** Somebody tries it from inside, twice. */
  readonly hints = { seconds: 0.4, cues: [[0.1, () => this.sounds.tock(-2, 0.4)], [0.3, () => this.sounds.tock(-2, 0.3)]] } as const;
  private readonly button: THREE.Group;
  private readonly gloves: readonly THREE.Group[];
  private readonly cap: THREE.Group;

  static async load(sounds: Sounds, isCalm: () => boolean): Promise<GloveButton> {
    const box = new Workbench("glove-box").add("paint", put(board(0.24, 0.2, 0.1, 0.03), 0, 0, 0.05), PAINT.teal, 0.5).add("paint", put(turned(0.076, 0.08, 0.02, 34, 0.006), 0, 0, 0.105, { tilt: Math.PI / 2 }), PAINT.cream).add("matt", put(board(0.19, 0.006, 0.05, 0.002), 0, 0.1, 0.05), "#2a1f1a");
    const top = new Workbench("glove-button").add("gloss", put(turned(0.058, 0.062, 0.036, 34, 0.014), 0, 0, 0.018, { tilt: Math.PI / 2 }), PAINT.yellow);
    const glove = async (side: number) => {
      const bench = new Workbench(`glove-${side}`);
      const coil = Array.from({ length: 33 }, (_, i): [number, number, number] => [Math.cos(i * 0.75) * 0.014, -0.11 + i * 0.0034, Math.sin(i * 0.75) * 0.014]);
      bench.add("gloss", cord(coil, 0.0035, 140), "#9fb4bd").add("felt", put(turned(0.034, 0.03, 0.03, 24, 0.012), 0, 0.012, 0), PAINT.red).add("felt", ball(0.042, [0, 0.062, 0], [1.05, 1, 0.75]), "#fff6e2").add("felt", ball(0.017, [-side * 0.045, 0.06, 0.006], [1.1, 1.3, 1]), "#fff6e2");
      for (const [i, x] of [-0.026, 0, 0.026].entries()) bench.add("felt", ball(0.0175, [x, 0.106 + (i === 1 ? 0.006 : 0), 0], [1, 1.5, 1]), "#fff6e2");
      return bench.glue();
    };
    const knitted = new Workbench("button-cap").add("knit", ball(0.078, [0, 0, 0], [1, 1, 0.75]), PAINT.pink).add("knit", put(plain(new THREE.TorusGeometry(0.07, 0.017, 12, 30)), 0, 0, 0), PAINT.cream).add("knit", ball(0.022, [0, 0, 0.066]), PAINT.cream);
    const [group, button, left, right, cap] = await Promise.all([box.glue(), top.glue(), glove(-1), glove(1), knitted.glue()]);
    return new GloveButton(sounds, isCalm, { group, button, gloves: [left, right], cap });
  }
  private constructor(sounds: Sounds, isCalm: () => boolean, { group, button, gloves, cap }: { group: THREE.Group; button: THREE.Group; gloves: THREE.Group[]; cap: THREE.Group }) {
    super(sounds, isCalm);
    this.handle = group;
    this.button = button;
    this.gloves = gloves;
    this.cap = cap;
    this.button.position.z = 0.11;
    this.group.add(group, button, ...gloves, cap);
    this.pose();
    this.cap.visible = false;
  }
  protected get seconds(): number {
    return this.act === 2 ? 3 : 2.6;
  }
  protected get cues() {
    const up = [0.2, () => this.sounds.boing(0.6, 1.2)] as const;
    return this.act === 2 ? [up, [1.7, () => this.sounds.pop(0.7, 0.5)] as const] : [up, [2.3, () => this.sounds.pop(0.9, 0.4)] as const];
  }
  /** Whether it has been put to bed. */
  get isCovered(): boolean {
    return this.cap.visible && this.isResting;
  }
  protected override begin(): void {
    this.act = (this.act + 1) % 3;
    this.cap.visible = this.act === 2;
    this.sounds.clunk(0.5);
  }
  protected stirAt(seconds: number): number {
    return 0.008 * (push(0, 0.2, seconds) + push(0.2, 0.4, seconds));
  }
  protected show(stirred: number): void {
    this.button.position.z = 0.11 - stirred;
  }
  protected pose(): void {
    const { act } = this;
    this.show(Math.max(0.018 * (this.part(0, 0.06) - this.part(0.12, 0.25)), this.isBetween(0, 0.06) ? this.stirred : 0));
    const isUp = this.part(0.2, 0.5) - this.part(this.seconds - 0.4, this.seconds);
    for (const [i, glove] of this.gloves.entries()) {
      const side = i ? 1 : -1;
      const isIn = act > 0 || i === 1;
      glove.visible = isIn && isUp > 0.02;
      const shake = act === 1 ? this.wag(0.9, 2, 3) : 0;
      const over = act === 2 ? this.part(1, 1.7) - this.part(2.1, 2.5) : 0;
      glove.position.set(act === 0 ? 0 : side * 0.052, 0.02 + 0.13 * isUp + shake * 0.018 - over * 0.05, 0.05 + over * 0.085);
      glove.rotation.set(over * 1.25, 0, act === 0 ? this.wag(0.55, 2.1, 3) * 0.5 : act === 1 ? side * 0.45 * this.part(0.5, 0.85) : side * 0.2);
    }
    if (act !== 2) return;
    const over = this.part(1, 1.7);
    this.cap.position.set(0, 0.29 * isUp * (1 - over), 0.06 + 0.08 * over);
    this.cap.scale.setScalar(Math.max(0.01, Math.max(isUp, over)));
  }
}

/** The fridge. Whoever lives there has an ice lolly, and likes the door shut. */
export class ColdFridge extends Surprise {
  readonly handle: THREE.Object3D;
  protected readonly seconds = 4;
  protected readonly cues = [[0.01, () => this.sounds.creak(0.4)], [1.3, () => this.sounds.pop(1.4, 0.4)], [1.9, () => this.sounds.pop(1.4, 0.4)], [3.5, () => this.sounds.thump(0.4)]] as const;
  /** Pushed from inside, twice, and not hard enough. */
  readonly hints = { seconds: 0.6, cues: [[0.3, () => this.sounds.thump(0.12)], [0.6, () => this.sounds.thump(0.12)]] } as const;
  private readonly door = new THREE.Group();
  private readonly lolly: THREE.Group;
  private readonly wing: THREE.Group;
  private readonly inside: THREE.Group;
  private readonly look: { open: THREE.Group; shut: THREE.Group };

  static async load(sounds: Sounds, isCalm: () => boolean): Promise<ColdFridge> {
    const { wide, high, deep, thick } = FRIDGE;
    const cold = "#cdeaf0";
    const box = new Workbench("fridge").add("paint", put(board(wide, high, thick, 0.02), 0, high / 2, -deep / 2 + thick / 2), cold);
    for (const x of [-1, 1]) box.add("paint", put(board(thick, high, deep, 0.02), (x * (wide - thick)) / 2, high / 2, 0), PAINT.cream, 0.5).add("wood", put(turned(0.028, 0.022, 0.05, 16), x * wide * 0.34, -0.02, deep * 0.3));
    for (const y of [thick / 2, high - thick / 2]) box.add("paint", put(board(wide, thick, deep, 0.02), 0, y, 0), PAINT.cream, 0.5);
    box.add("felt", ball(0.12, [0.03, 0.05, -0.02], [1.35, 0.35, 1]), "#ffffff");
    const leaf = new Workbench("fridge-door").add("paint", put(board(wide, high, 0.05, 0.03), -wide / 2, 0, 0.025), PAINT.cream, 0.6).add("gloss", put(board(0.03, 0.17, 0.035, 0.014), 0.055 - wide, 0.1, 0.07), PAINT.red).add("gloss", ball(0.028, [-0.2, 0.2, 0.05], [1, 1, 0.4]), PAINT.teal).add("gloss", ball(0.028, [-0.13, 0.14, 0.05], [1, 1, 0.4]), PAINT.yellow);
    const penguin = new Workbench("penguin").add("felt", ball(0.105, [0, 0.1, 0], [1.1, 1.05, 0.95]), PAINT.navy).add("felt", ball(0.088, [0, 0.092, 0.028], [1, 1, 0.92]), "#fff6e2").add("felt", ball(0.112, [0, 0.265, 0], [1.1, 0.95, 1]), PAINT.navy).add("felt", ball(0.1, [0, 0.253, 0.024], [1.02, 0.85, 0.92]), "#fff6e2");
    penguin.add("gloss", ball(0.024, [0, 0.238, 0.122], [1.3, 0.75, 0.9]), PAINT.orange).add("knit", put(plain(new THREE.TorusGeometry(0.083, 0.024, 14, 30).rotateX(Math.PI / 2)), 0, 0.186, 0.004), PAINT.red).add("knit", put(board(0.045, 0.09, 0.02, 0.009), 0.05, 0.14, 0.1, { lean: -0.15 }), PAINT.red);
    for (const x of [-1, 1]) penguin.add("gloss", ball(0.036, [x * 0.052, 0.012, 0.075], [1, 0.45, 1.3]), PAINT.orange).add("felt", ball(0.014, [x * 0.075, 0.236, 0.105], [1, 0.7, 0.5]), PAINT.pink);
    const flipper = () => new Workbench("flipper").add("felt", ball(0.05, [0, -0.045, 0], [0.45, 1.25, 0.8]), PAINT.navy).glue();
    const ice = new Workbench("lolly").add("gloss", put(board(0.052, 0.085, 0.028, 0.013), 0, 0.075, 0), PAINT.pink).add("gloss", put(board(0.052, 0.03, 0.0285, 0.01), 0, 0.103, 0), PAINT.yellow).add("wood", put(board(0.014, 0.06, 0.01, 0.004), 0, 0.012, 0));
    const [group, door, body, wing, holding, lolly, face] = await Promise.all([box.glue(), leaf.glue(), penguin.glue(), flipper(), flipper(), ice.glue(), eyes(0.086, 0.0165)]);
    return new ColdFridge(sounds, isCalm, { group, door, body, wing, holding, lolly, face });
  }
  private constructor(sounds: Sounds, isCalm: () => boolean, { group, door, body, wing, holding, lolly, face }: { group: THREE.Group; door: THREE.Group; body: THREE.Group; wing: THREE.Group; holding: THREE.Group; lolly: THREE.Group; face: Awaited<ReturnType<typeof eyes>> }) {
    super(sounds, isCalm);
    const { wide, high, deep } = FRIDGE;
    this.look = face;
    this.lolly = lolly;
    this.wing = wing;
    face.group.position.set(0, 0.278, 0.109);
    wing.position.set(0.108, 0.165, 0.01);
    holding.position.set(-0.1, 0.165, 0.03);
    holding.rotation.set(-1.5, 0, 0.35);
    this.inside = new THREE.Group().add(body, face.group, wing, holding, lolly);
    this.inside.position.set(0.01, 0.075, 0.03);
    this.inside.scale.setScalar(1.35);
    this.door.add(door);
    // The other way round, the open door would be between the penguin and whoever stands in the room.
    this.door.position.set(wide / 2, high / 2, deep / 2);
    this.group.add(group, this.door, this.inside);
    this.handle = this.door;
    this.pose();
  }
  protected stirAt(seconds: number): number {
    return THREE.MathUtils.degToRad(2) * (push(0, 0.3, seconds) + push(0.3, 0.6, seconds));
  }
  protected show(stirred: number): void {
    this.door.rotation.y = stirred;
  }
  protected pose(): void {
    const isOpen = this.part(0, 0.6) - this.part(3, 3.5);
    this.show(Math.max(1.75 * isOpen, this.isBetween(0, 0.6) ? this.stirred : 0));
    this.inside.visible = isOpen > 0;
    const lick = this.wag(1.1, 2.3, 2);
    this.lolly.position.set(-0.1, 0.12 + Math.max(0, lick) * 0.035, 0.125);
    this.lolly.rotation.z = -0.25;
    const isShut = this.isBetween(0.95, 1.1) || this.isBetween(2.35, 2.5);
    this.look.open.visible = !isShut;
    this.look.shut.visible = isShut;
    // Out for the door, and back with it.
    const reach = this.part(2.5, 2.95) - this.part(3.1, 3.5);
    this.wing.rotation.set(-1.3 * reach, 0, 0.35 + 0.5 * reach);
    this.inside.rotation.y = 0.2 * reach;
  }
}
const FRIDGE = { wide: 0.46, high: FRIDGE_STANDS.high, deep: 0.4, thick: 0.045 };

/** One of these is under every other, up to the tenth. */
const DAY = "TODAY";
const DUCK_ON = 10;
const LEAF = { width: 0.24, height: 0.27 };
const LEAF_AT = { y: -0.022, z: 0.0325 };
/** Where the middle of a leaf goes that is lifted from below by so many radians: its upper edge stays where it is glued. */
const hangsLower = (angle: number) => ({ y: (LEAF.height / 2) * (1 - Math.cos(angle)), z: (LEAF.height / 2) * Math.sin(angle) });

/** A calendar with a leaf for every day. They are all the same one. */
export class TearOffCalendar extends Surprise {
  readonly handle: THREE.Object3D;
  protected readonly seconds = 1.6;
  protected readonly cues = [[0.01, () => this.sounds.tear(0.7)]] as const;
  /** There is a draught, and nobody hears it. */
  readonly hints = { seconds: 0.7, cues: [] } as const;
  /** Leaves torn off so far. */
  private torn = 0;
  private readonly falling: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly next: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly pictures: { day: THREE.Texture; duck: THREE.Texture };

  static async load(sounds: Sounds, isCalm: () => boolean): Promise<TearOffCalendar> {
    const pad = await new Workbench("calendar").add("card", put(board(LEAF.width + 0.03, 0.34, 0.012, 0.005), 0, 0, 0.006), PAINT.red).add("paper", put(board(LEAF.width, LEAF.height, 0.022, 0.004), 0, -0.022, 0.02)).add("gloss", put(turned(0.012, 0.012, 0.02, 14), 0, 0.15, 0.015, { tilt: Math.PI / 2 }), PAINT.yellow).glue();
    return new TearOffCalendar(sounds, isCalm, pad);
  }
  private constructor(sounds: Sounds, isCalm: () => boolean, pad: THREE.Group) {
    super(sounds, isCalm);
    this.handle = pad;
    this.pictures = { day: leafTexture(DAY), duck: leafTexture(null) };
    const leaf = () => {
      const material = new THREE.MeshStandardMaterial({ map: this.pictures.day, roughness: 0.95, side: THREE.DoubleSide });
      litByHalls(material);
      return new THREE.Mesh(new THREE.PlaneGeometry(LEAF.width, LEAF.height), material);
    };
    this.next = leaf();
    this.falling = leaf();
    this.group.add(pad, this.next, this.falling);
    this.pose();
  }
  /** What can be read on it now. */
  get says(): string {
    return this.torn % DUCK_ON === DUCK_ON - 1 ? "a duck" : DAY;
  }
  private get picture(): THREE.Texture {
    return this.says === DAY ? this.pictures.day : this.pictures.duck;
  }
  protected override begin(): void {
    this.falling.material.map = this.picture;
    this.torn++;
    this.next.material.map = this.picture;
  }
  protected stirAt(seconds: number): number {
    return THREE.MathUtils.degToRad(15) * push(0, 0.7, seconds);
  }
  protected show(stirred: number): void {
    this.next.position.set(0, LEAF_AT.y + hangsLower(stirred).y, LEAF_AT.z + hangsLower(stirred).z);
    this.next.rotation.x = -stirred;
  }
  protected pose(): void {
    this.show(0);
    // As it hung when somebody took it.
    const curled = this.stirred * (1 - this.part(0, 0.3));
    const fallen = this.part(0, 1.6);
    this.falling.visible = !this.isResting && fallen < 1;
    this.falling.position.set(this.wag(0.1, 1.6, 1.5) * 0.07, LEAF_AT.y + hangsLower(curled).y - fallen * 1.35, LEAF_AT.z + 0.0035 + hangsLower(curled).z + 0.22 * Math.min(1, fallen * 4));
    this.falling.rotation.set(-0.9 * fallen - curled, 0, this.wag(0.1, 1.6, 1.5) * 0.35);
  }
  dispose(): void {
    this.pictures.day.dispose();
    this.pictures.duck.dispose();
  }
}
/** The day in thick crayon, or somebody's best duck. */
function leafTexture(day: string | null): THREE.Texture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [480, 540];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fdf6e3";
  context.fillRect(0, 0, 480, 540);
  const hand = new Hand(context, 21);
  if (day) hand.words(day, 240, 320, 150, INK.red, { bold: 0.05 });
  else {
    const round = (x: number, y: number, wide: number, high: number) => Array.from({ length: 26 }, (_, i) => [x + Math.cos((i / 25) * Math.PI * 2) * wide, y + Math.sin((i / 25) * Math.PI * 2) * high] as const);
    for (const [shape, color] of [[round(240, 350, 140, 90), INK.yellow], [round(310, 210, 82, 78), INK.yellow], [round(400, 222, 34, 18), INK.orange], [round(215, 345, 62, 38), INK.orange]] as const) hand.fill(shape, color, { step: 16 }).line(shape, INK.ink, 9);
    hand.fill(round(328, 192, 11, 13), INK.ink);
    hand.line([[90, 455], [150, 440], [210, 455], [270, 440], [330, 455], [390, 440]], INK.blue, 10);
  }
  return canvasTexture(canvas);
}

export interface RoomSurprises {
  drawer: SockDrawer;
  button: GloveButton;
  fridge: ColdFridge;
  calendar: TearOffCalendar;
}
export async function roomSurprises(sounds: Sounds, isCalm: () => boolean): Promise<RoomSurprises> {
  const [drawer, button, fridge, calendar] = await Promise.all([SockDrawer.load(sounds, isCalm), GloveButton.load(sounds, isCalm), ColdFridge.load(sounds, isCalm), TearOffCalendar.load(sounds, isCalm)]);
  return { drawer, button, fridge, calendar };
}
