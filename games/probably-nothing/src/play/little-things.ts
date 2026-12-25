import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { Ride } from "../ride/ride.ts";
import { eggFront, face } from "../world/face.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { board, PAINT, plain, put, scrap, turned, Workbench } from "../world/workshop.ts";
import { catShape } from "./machines/cat-box.ts";
import { addBody, addEyes, FUR } from "./machines/hamster.ts";

/** What a little thing needs of a ride. */
export type LittleHost = Pick<Ride, "scene" | "brakes" | "fast" | "z"> & {
  readonly hands: Pick<Ride["hands"], "add" | "remove">;
  readonly services: { readonly audio: Pick<Ride["services"]["audio"], "boing" | "squeak" | "pop" | "meow" | "tock">; readonly gfx: { readonly reducedMotion: boolean } };
};

const IN_SIGHT = 45;
const BEHIND = 4;
/** Metres ahead from which the wagon goes a little slower, so that a finger gets there. */
const SLOWS_WITHIN = 11;
const PACE = 0.6;
const LONG_AGO = 1000;

const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep] = [1, 1, 1]) => put(plain(new THREE.SphereGeometry(radius, 20, 14).scale(wide!, high!, deep!), 0.2), x, y, z);
const hill = (t: number) => Math.sin(clamp(t, 0, 1) * Math.PI);

/** Something small beside the line that does something funny when it is touched. Nobody asks for it, nobody speaks about it, and nothing depends on it. */
abstract class LittleThing {
  /** It stands on y = 0 and faces +z, to whoever is coming. */
  protected readonly group = new THREE.Group();
  /** Seconds since the last touch. */
  protected since = LONG_AGO;
  protected touches = 0;
  protected readonly ride: LittleHost;
  private readonly grip;
  private readonly brake: string;

  constructor(ride: LittleHost, { hall, side, x = 1.5, touched, radius }: { hall: number; side: -1 | 1; x?: number; touched: THREE.Object3D; radius: number }) {
    this.ride = ride;
    this.brake = `little thing ${hall}`;
    this.group.position.set(side * x, 0, -(hall + 0.6) * HALL_LENGTH);
    this.group.rotation.y = -side * 0.45;
    this.group.visible = false;
    ride.scene.add(this.group);
    this.grip = { id: `little-${hall}`, verb: "press" as const, on: this.group, object: touched, radius, enabled: false, onPress: () => this.touch() };
    ride.hands.add(this.grip);
  }
  /** What it sounds like, besides what `show` does. */
  protected abstract answer(): void;
  protected abstract show(before: number): void;
  /** Whether it can be touched now. */
  protected get isReady(): boolean {
    return this.since > 1.2;
  }
  protected get isStill(): boolean {
    return this.ride.services.gfx.reducedMotion;
  }
  private touch(): void {
    if (!this.isReady) return;
    this.since = 0;
    this.touches++;
    this.answer();
  }
  update(dt: number): void {
    const { ride, group, grip } = this;
    const ahead = ride.z - group.position.z;
    group.visible = ahead < IN_SIGHT && ahead > -BEHIND;
    grip.enabled = group.visible && this.isReady;
    if (!ride.fast && ahead > 0 && ahead < SLOWS_WITHIN) ride.brakes.set(this.brake, PACE);
    else ride.brakes.delete(this.brake);
    if (!group.visible) return;
    const before = this.since;
    this.since += dt;
    this.show(before);
  }
  dispose(): void {
    const { ride, group, grip } = this;
    ride.brakes.delete(this.brake);
    ride.hands.remove(grip);
    group.removeFromParent();
    scrap(group);
  }
}

/** A chick is asleep on the blocks. */
class SleepingChick extends LittleThing {
  private static readonly awakeFor = 2.6;
  private readonly chick: THREE.Group;
  private readonly eyes: { open: THREE.Group; shut: THREE.Group };
  static async load(ride: LittleHost): Promise<LittleThing> {
    const at = { at: [0, 0.24, 0], width: 0.36, front: eggFront(0.21, 0.2, 0.2) } as const;
    const body = new Workbench("a chick").add("paint", ball(0.21, 0, 0.2, 0, [1, 0.96, 0.96]), "#f6cf4d", 0).add("paint", ball(0.05, 0, 0.19, 0.205, [1, 0.6, 0.9]), PAINT.orange, 0).add("paint", ball(0.03, 0, 0.42, 0, [0.7, 1.6, 0.7]), "#f6cf4d", 0);
    for (const side of [-1, 1]) body.add("paint", ball(0.09, side * 0.2, 0.19, -0.01, [0.45, 0.8, 1]), "#e9b936", 0).add("paint", ball(0.045, side * 0.08, 0.015, 0.1, [1, 0.4, 1.5]), PAINT.orange, 0);
    const [pile, chick, open, shut] = await Promise.all([
      new Workbench("blocks under a sleeper").add("paint", put(board(0.46, 0.4, 0.44), -0.02, 0.2, 0, { turn: 0.1 }), PAINT.teal).add("paint", put(board(0.36, 0.36, 0.36), 0.52, 0.18, 0.06, { turn: -0.3 }), PAINT.yellow).glue(),
      body.glue(),
      face(new Workbench("awake"), "gloss", at).glue(),
      face(new Workbench("asleep"), "gloss", { ...at, isAsleep: true }).glue(),
    ]);
    return new SleepingChick(ride, pile, chick, { open, shut });
  }
  private constructor(ride: LittleHost, pile: THREE.Group, body: THREE.Group, eyes: SleepingChick["eyes"]) {
    const chick = new THREE.Group().add(body, eyes.open, eyes.shut);
    super(ride, { hall: PLACES.genesis, side: 1, touched: chick, radius: 0.3 });
    [this.chick, this.eyes] = [chick, eyes];
    chick.position.y = 0.4;
    markMoving(chick);
    this.group.add(pile, chick);
  }
  protected answer(): void {
    this.ride.services.audio.boing(0.8, 1.3);
  }
  protected show(before: number): void {
    const { since, chick, eyes, ride } = this;
    const isAwake = since < SleepingChick.awakeFor;
    if (!isAwake && before < SleepingChick.awakeFor) ride.services.audio.tock();
    [eyes.open.visible, eyes.shut.visible] = [isAwake, !isAwake];
    chick.position.y = 0.4 + (this.isStill ? 0 : hill(since / 0.45) * 0.3);
    // Left, right, and nothing there.
    chick.rotation.y = isAwake ? Math.sin(clamp((since - 0.6) / 1.5, 0, 1) * Math.PI * 2) * 0.5 : 0;
    const lands = hill((since - 0.45) / 0.2) * 0.14;
    chick.scale.set(1 + lands, 1 - lands, 1 + lands);
  }
}

/** A cat has a good box. There is a smaller one beside it. */
class SmallerBox extends LittleThing {
  /** From the one it is in to one that nobody could call a box for a cat. */
  private static readonly boxes = [{ x: -0.42, size: 0.44, sits: 0.02 }, { x: 0.12, size: 0.25, sits: 0.05 }, { x: 0.48, size: 0.12, sits: 0.1 }] as const;
  private readonly cat: THREE.Group;
  static async load(ride: LittleHost): Promise<LittleThing> {
    const bench = new Workbench("three boxes");
    for (const { x, size } of SmallerBox.boxes) {
      bench.add("card", put(board(size, 0.02, size, 0.004), x, 0.01, 0));
      for (const side of [-1, 1]) bench.add("card", put(board(size, size * 0.5, 0.02, 0.004), x, size * 0.25, (side * size) / 2)).add("card", put(board(0.02, size * 0.5, size, 0.004), x + (side * size) / 2, size * 0.25, 0));
    }
    const [boxes, cat] = await Promise.all([bench.glue(), catShape("#f0913f")]);
    return new SmallerBox(ride, boxes, cat);
  }
  private constructor(ride: LittleHost, boxes: THREE.Group, cat: THREE.Group) {
    const sitter = new THREE.Group().add(cat);
    super(ride, { hall: PLACES.kitties, side: -1, x: 1.9, touched: sitter, radius: 0.4 });
    this.group.scale.setScalar(1.35);
    cat.scale.setScalar(2);
    this.cat = sitter;
    markMoving(sitter);
    this.group.add(boxes, sitter);
  }
  protected answer(): void {
    this.ride.services.audio.meow();
  }
  protected show(before: number): void {
    const { boxes } = SmallerBox;
    const { since, cat, touches, ride } = this;
    const to = boxes[touches % boxes.length]!;
    const from = boxes[Math.max(0, touches - 1) % boxes.length]!;
    const t = clamp(since / 0.55, 0, 1);
    if (before < 0.55 && since >= 0.55) ride.services.audio.pop(1.4 - to.size);
    const lands = hill((since - 0.55) / 0.3) * 0.22;
    cat.position.set(from.x + (to.x - from.x) * t, from.sits + (to.sits - from.sits) * t + (this.isStill ? 0 : hill(t) * 0.4), 0);
    cat.scale.set(1 + lands, 1 - lands, 1 + lands);
    // It finds a way to be comfortable.
    cat.rotation.z = since > 0.9 && since < 1.8 ? Math.sin((since - 0.9) * 14) * 0.05 * (1.8 - since) : 0;
  }
}

/** One picture hangs crooked. Put it straight, and the others let go. */
class CrookedPicture extends LittleThing {
  private static readonly crooked = 0.38;
  private readonly pictures: readonly THREE.Group[];
  static async load(ride: LittleHost): Promise<LittleThing> {
    const wall = new Workbench("a wall for four pictures").add("paint", put(board(1.36, 1.5, 0.06), 0, 0.85, -0.05), PAINT.navy, 0.1);
    for (const side of [-1, 1]) wall.add("wood", put(board(0.1, 0.1, 0.5), side * 0.5, 0.05, -0.05));
    const picture = (seed: string, sky: string, draw: (bench: Workbench) => Workbench) => {
      const bench = new Workbench(seed).add("paint", put(board(0.5, 0.42, 0.04), 0, -0.21, 0.02), PAINT.yellow, 0.1).add("paint", put(board(0.4, 0.32, 0.02), 0, -0.21, 0.036), sky, 0);
      return draw(bench).add("paint", put(turned(0.016, 0.016, 0.05, 10), 0, -0.02, 0.05, { tilt: Math.PI / 2 }), PAINT.cream, 0).glue();
    };
    const flat = (radius: number, x: number, y: number) => put(turned(radius, radius, 0.012, 28), x, y, 0.052, { tilt: Math.PI / 2 });
    const [board_, ...pictures] = await Promise.all([
      wall.glue(),
      picture("a sun", "#8fc4e8", (bench) => bench.add("paint", flat(0.09, 0, -0.21), PAINT.yellow, 0)),
      picture("a house", "#bfe0c0", (bench) => bench.add("paint", put(board(0.16, 0.14, 0.012), 0, -0.26, 0.052), PAINT.red, 0).add("paint", put(plain(new THREE.CylinderGeometry(0.12, 0.12, 0.012, 3)), 0, -0.16, 0.052, { tilt: Math.PI / 2, lean: Math.PI }), "#7a4a35", 0)),
      picture("a fish", "#4a82bd", (bench) => bench.add("paint", put(plain(new THREE.SphereGeometry(0.09, 20, 12).scale(1.2, 0.7, 0.12)), 0.02, -0.21, 0.05), PAINT.orange, 0).add("paint", put(plain(new THREE.CylinderGeometry(0.06, 0.06, 0.012, 3)), -0.11, -0.21, 0.052, { tilt: Math.PI / 2, lean: -Math.PI / 2 }), PAINT.orange, 0)),
      picture("an apple", "#f3e2bf", (bench) => bench.add("paint", flat(0.085, 0, -0.22), PAINT.red, 0).add("paint", put(board(0.02, 0.07, 0.012), 0.01, -0.12, 0.052, { lean: -0.3 }), PAINT.green, 0)),
    ]);
    return new CrookedPicture(ride, board_, pictures);
  }
  private constructor(ride: LittleHost, wall: THREE.Group, pictures: THREE.Group[]) {
    super(ride, { hall: PLACES.jpegs, side: 1, x: 1.95, touched: pictures[0]!, radius: 0.3 });
    this.pictures = pictures;
    this.group.add(wall, ...pictures);
    for (const [i, picture] of pictures.entries()) {
      picture.position.set(i % 2 ? 0.33 : -0.33, i < 2 ? 1.5 : 0.92, 0);
      markMoving(picture);
    }
  }
  protected answer(): void {
    this.ride.services.audio.tock();
  }
  protected show(before: number): void {
    const { crooked } = CrookedPicture;
    for (const [i, picture] of this.pictures.entries()) {
      // The first goes at once. Then nothing, for just long enough to be pleased with it.
      const starts = i === 0 ? 0 : 0.55 + i * 0.22;
      const age = this.since - starts;
      if (i > 0 && this.touches > 0 && before < starts && age >= 0) this.ride.services.audio.squeak(1.2 - i * 0.15);
      const way = i % 2 ? -1 : 1;
      const isCrookedAfter = (i === 0) === (this.touches % 2 === 0);
      const [from, to] = isCrookedAfter ? [0, crooked * way] : [crooked * way, 0];
      const swing = this.isStill || age < 0 ? 0 : Math.sin(age * 13) * Math.exp(-age * 4) * 0.16;
      picture.rotation.z = from + (to - from) * smoothstep(0, 0.2, age) + swing;
    }
  }
}

/** Five of them asleep in a row. One wakes up, and that wakes the next. */
class HamsterWave extends LittleThing {
  private static readonly later = 0.32;
  private readonly hamsters: readonly { body: THREE.Group; open: THREE.Group; shut: THREE.Group }[];
  static async load(ride: LittleHost): Promise<LittleThing> {
    const coats = [FUR.back, "#b9896a", "#f0cfa0", "#9a92a8", "#e2a86a"];
    const hamsters = await Promise.all(coats.map(async (coat, i) => {
      const [body, open, shut] = await Promise.all([addBody(new Workbench(`sleeper ${i}`), coat).glue(), addEyes(new Workbench(`eyes ${i}`), true).glue(), addEyes(new Workbench(`lids ${i}`), false).glue()]);
      return { body: new THREE.Group().add(body, open, shut), open, shut };
    }));
    return new HamsterWave(ride, hamsters);
  }
  private constructor(ride: LittleHost, hamsters: HamsterWave["hamsters"]) {
    super(ride, { hall: PLACES.merge, side: -1, x: 1.45, touched: hamsters[0]!.body, radius: 0.3 });
    this.hamsters = hamsters;
    // In a line along the track, so that it runs ahead of the wagon.
    this.group.rotation.y = 0;
    for (const [i, { body }] of hamsters.entries()) {
      body.position.set(0, 0, 1 - i * 0.95);
      body.rotation.y = -Math.PI / 2 + 0.5;
      markMoving(body);
      this.group.add(body);
    }
  }
  protected override get isReady(): boolean {
    return this.since > this.hamsters.length * HamsterWave.later + 1;
  }
  protected answer(): void {}
  protected show(before: number): void {
    for (const [i, { body, open, shut }] of this.hamsters.entries()) {
      const age = this.since - i * HamsterWave.later;
      if (age >= 0 && before - i * HamsterWave.later < 0) this.ride.services.audio.squeak(0.9 + i * 0.12);
      const isAwake = age >= 0 && age < 1.6;
      [open.visible, shut.visible] = [isAwake, !isAwake];
      const up = isAwake && !this.isStill ? hill(age / 0.4) * 0.4 + hill((age - 0.45) / 0.3) * 0.18 : 0;
      const breath = isAwake ? 0 : Math.sin(this.ride.z * 0.4 + i) * 0.03;
      body.position.y = up;
      body.scale.set(2.4, 2.4 * (isAwake ? 1 + up * 0.35 : 0.82 + breath), 2.4);
    }
  }
}

/** Three frogs, each a little bigger than the one before. The third goes too far. */
class ProudFrogs extends LittleThing {
  private static readonly puffs = [{ at: 0, big: 1.3 }, { at: 0.6, big: 1.55 }, { at: 1.2, big: 1.95 }] as const;
  private static readonly leavesAt = 2;
  private readonly frogs: readonly THREE.Group[];
  static async load(ride: LittleHost): Promise<LittleThing> {
    const [log, ...frogs] = await Promise.all([
      new Workbench("a log").add("wood", put(turned(0.16, 0.16, 1.5, 24), 0, 0.16, 0, { lean: Math.PI / 2 })).glue(),
      ...["#7cb862", "#5fa86f", "#a5c455"].map((green, i) => {
        const bench = new Workbench(`frog ${i}`).add("paint", ball(0.15, 0, 0.13, 0, [1.12, 0.86, 1]), green, 0).add("paint", ball(0.11, 0, 0.1, 0.055, [1.05, 0.8, 0.9]), "#f1efc4", 0);
        for (const side of [-1, 1]) bench.add("paint", ball(0.045, side * 0.08, 0.235, 0.05), green, 0).add("paint", ball(0.05, side * 0.13, 0.03, 0.09, [1.1, 0.5, 1.4]), green, 0);
        return face(bench, "gloss", { at: [0, 0.175, 0.012], width: 0.3, front: eggFront(0.17, 0.13, 0.15), eyes: 0.062, apart: 0.08 }).glue();
      }),
    ]);
    return new ProudFrogs(ride, log, frogs);
  }
  private constructor(ride: LittleHost, log: THREE.Group, frogs: THREE.Group[]) {
    super(ride, { hall: PLACES.head, side: 1, x: 1.8, touched: frogs[0]!, radius: 0.28 });
    this.frogs = frogs;
    this.group.add(log, ...frogs);
    for (const [i, frog] of frogs.entries()) {
      frog.position.set(-0.5 + i * 0.46, 0.3, 0);
      markMoving(frog);
    }
  }
  /** There are only two left after that. */
  protected override get isReady(): boolean {
    return this.touches === 0;
  }
  protected answer(): void {}
  protected show(before: number): void {
    const { puffs, leavesAt } = ProudFrogs;
    const { since, ride, frogs } = this;
    const { audio } = ride.services;
    const hasBegun = this.touches > 0;
    if (hasBegun && before < leavesAt && since >= leavesAt) audio.pop(1.6);
    const gone = hasBegun ? Math.max(0, since - leavesAt) : 0;
    for (const [i, frog] of frogs.entries()) {
      const { at, big } = puffs[i]!;
      if (hasBegun && before < at + 0.001 && since >= at) audio.squeak(1.2 - i * 0.2);
      const puffed = hasBegun ? smoothstep(at, at + 0.35, since) : 0;
      // The other two think better of it.
      const size = 1 + (big - 1) * (i === 2 ? puffed : puffed * (1 - smoothstep(0.5, 0.9, gone)));
      frog.scale.set(size, size * (i === 2 ? 1.05 : 1), size);
      frog.rotation.x = i === 2 ? 0 : -0.7 * smoothstep(0.6, 1, gone);
      if (i < 2) continue;
      frog.position.y = 0.3 + 0.55 * gone + 0.22 * gone ** 2;
      frog.rotation.z = this.isStill ? 0 : Math.sin(gone * 2.2) * 0.2;
      frog.visible = frog.position.y < 5;
    }
  }
}

/** One in a ride, in a hall that nobody else needs. The quiet rides have none. */
const PLACES = { genesis: 21, kitties: 12, jpegs: 14, merge: 11, head: 24 } as const;
const LOADS: Record<keyof typeof PLACES, (ride: LittleHost) => Promise<LittleThing>> = { genesis: SleepingChick.load, kitties: SmallerBox.load, jpegs: CrookedPicture.load, merge: HamsterWave.load, head: ProudFrogs.load };
const has = (look: string): look is keyof typeof PLACES => look in PLACES;

export const littleHall = (look: string): number | null => (has(look) ? PLACES[look] : null);
export const loadLittleThing = async (look: string, ride: LittleHost): Promise<LittleThing | null> => (has(look) ? LOADS[look](ride) : null);
export type { LittleThing };
