import * as THREE from "three";
import { approach } from "../../engine/math.ts";
import { board, cutOut, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Wide and high enough for the wagon to go through, with whoever is in it. */
const DOORWAY = { width: 1.7, height: 2.36 };
const LEAF = { width: DOORWAY.width / 2 - 0.01, height: DOORWAY.height - 0.04, thick: 0.07 };
const POST = 0.2;
/** Three on each side, fat enough for a whole hand. */
const LATCH = { from: 0.17, long: 0.4, high: 0.13, thick: 0.08, ups: [1.62, 1.12, 0.62] };
const PAINTS = [PAINT.red, PAINT.yellow, PAINT.blue, PAINT.green, PAINT.orange, PAINT.pink] as const;
export const LATCHES = PAINTS.length;
/** Which latch each of those who come gets hold of, one after the other. */
const HELD_FIRST = [4, 1, 3, 0, 5, 2] as const;
/** Past the posts and round the corner: whoever opens it has room for that behind it. */
const SWINGS = 1.9;

interface Latch {
  object: THREE.Object3D;
  /** Whoever holds it does so with this. */
  mitten: THREE.Object3D;
  side: -1 | 1;
  /** 0 is shut, 1 is upright. */
  up: number;
  /** 0 is on the latch, 1 is out of sight. */
  away: number;
  isHeld: boolean;
}

/** A shed over the line with six latches on its doors. One pair of hands gets one of them open, and then the one before it springs shut. */
export class LatchShed extends Machine {
  private readonly leaves: { object: THREE.Object3D; side: -1 | 1 }[];
  private readonly latches: Latch[];
  /** The one that the player has opened last. */
  private mine: number | null = null;
  private isOpening = false;
  private swung = 0;

  static async load(sounds: MachineSounds): Promise<LatchShed> {
    const [frame, leaves, latches, mittens] = await Promise.all([frameShape(), Promise.all(([-1, 1] as const).map(leafShape)), Promise.all(PAINTS.map(latchShape)), Promise.all(PAINTS.map((_, i) => mittenShape(PAINTS[(i + 2) % LATCHES]!)))]);
    return new LatchShed(sounds, { frame, leaves, latches, mittens });
  }
  private constructor(sounds: MachineSounds, made: { frame: THREE.Group } & Record<"leaves" | "latches" | "mittens", THREE.Group[]>) {
    super(sounds);
    this.group.add(made.frame);
    this.leaves = made.leaves.map((object, i) => ({ object: this.moving(object, (i ? 1 : -1) * (DOORWAY.width / 2), 0.02, 0), side: i ? 1 : -1 }));
    this.latches = made.latches.map((object, i) => {
      const side = i < LATCH.ups.length ? -1 : 1;
      const y = LATCH.ups[i % LATCH.ups.length]!;
      const leaf = this.leaves[side < 0 ? 0 : 1]!.object;
      leaf.add(object);
      object.position.set(-side * LATCH.from, y, LEAF.thick / 2 + LATCH.thick / 2 + 0.01);
      object.scale.x = side;
      const mitten = this.moving(made.mittens[i]!, 0, y + 0.02, LEAF.thick / 2 + LATCH.thick + 0.05);
      mitten.scale.x = side;
      mitten.visible = false;
      this.grips.push({ id: `latch-${i}`, on: leaf, object, radius: 0.17, enabled: false, verb: "press", clicks: "quiet", onPress: () => this.press(i) });
      return { object, mitten, side, up: 0, away: 1, isHeld: false };
    });
  }
  /** Which of them are up. */
  get isUp(): boolean[] {
    return this.latches.map(({ isHeld }, i) => isHeld || this.mine === i);
  }
  /** They can be tried. */
  open(): void {
    for (const [i, grip] of (this.grips as Grip[]).entries()) grip.enabled = !this.latches[i]!.isHeld && !this.isOpening;
  }
  private press(i: number): void {
    if (this.mine !== null && this.mine !== i) this.sounds.boing(0.7, 1.3);
    this.mine = this.mine === i ? null : i;
    this.sounds.impact(0.8, 3, "box");
  }
  /** Somebody else has got hold of one. */
  hold(): void {
    const next = HELD_FIRST.find((i) => !this.latches[i]!.isHeld);
    if (next === undefined) return;
    this.latches[next]!.isHeld = true;
    this.grips[next]!.enabled = false;
    if (this.mine === next) this.mine = null;
    this.sounds.impact(0.8, 3, "box");
  }
  /** All of them at once, and the doors go. */
  openDoors(): void {
    while (this.latches.some(({ isHeld }) => !isHeld)) this.hold();
    this.isOpening = true;
    this.sounds.creak(1.4);
  }
  /** It has been open for a while. */
  finish(): void {
    this.openDoors();
    this.swung = 1;
    for (const latch of this.latches) latch.up = 1;
  }

  override update(dt: number): void {
    super.update(dt);
    this.swung = approach(this.swung, this.isOpening ? 1 : 0, 2.6, dt);
    for (const { object, side } of this.leaves) object.rotation.y = -side * this.swung * SWINGS;
    for (const [i, latch] of this.latches.entries()) {
      const { object, mitten, side, isHeld } = latch;
      const isUp = isHeld || this.mine === i;
      latch.up = approach(latch.up, isUp ? 1 : 0, isUp ? 13 : 20, dt);
      object.rotation.z = side * latch.up * (Math.PI / 2);
      // Lets go as soon as the door does.
      const reaches = isHeld && !this.isOpening ? 1 : 0;
      latch.away = approach(latch.away, 1 - reaches, reaches ? 8 : 16, dt);
      mitten.visible = latch.away < 0.97;
      mitten.position.x = side * (DOORWAY.width / 2 - LATCH.from + 0.05 + latch.away * 0.7);
    }
  }
}

/** Two posts and a gable, with a picture of what is inside. */
function frameShape(): Promise<THREE.Group> {
  const bench = new Workbench("latch shed");
  const { width, height } = DOORWAY;
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(POST, height + 0.05, 0.24, 0.04), side * (width / 2 + POST / 2), (height + 0.05) / 2, 0), PAINT.cream, 0.6);
    for (const y of LATCH.ups) bench.add("gold", put(board(0.07, 0.24, 0.06, 0.02), side * (width / 2 + 0.07), y + 0.02, 0.125), "#e0ad45");
  }
  const half = width / 2 + POST + 0.12;
  const gable = new THREE.Shape().moveTo(-half, 0).lineTo(half, 0).lineTo(half, 0.1).lineTo(0, 0.68).lineTo(-half, 0.1).lineTo(-half, 0);
  bench.add("paint", put(cutOut(gable, 0.2, 0.03), 0, height + 0.02, -0.1), PAINT.red, 0.5);
  for (const side of [-1, 1]) bench.add("paint", put(board(half * 1.18, 0.09, 0.44, 0.03), side * half * 0.5, height + 0.46, 0, { lean: -side * Math.atan2(0.58, half) }), PAINT.teal, 0.5);
  // The wheel that it is all about.
  bench.add("paint", put(lathed(0.21, 0.21, 0.05, 40, 0.012), 0, height + 0.29, 0.115, { tilt: Math.PI / 2 }), PAINT.yellow, 0.4).add("paint", put(lathed(0.06, 0.06, 0.05, 24, 0.012), 0, height + 0.29, 0.14, { tilt: Math.PI / 2 }), PAINT.red, 0.2);
  for (let i = 0; i < 6; i++) bench.add("paint", put(plain(new THREE.CylinderGeometry(0.026, 0.026, 0.03, 16)), Math.cos((i / 6) * Math.PI * 2) * 0.135, height + 0.29 + Math.sin((i / 6) * Math.PI * 2) * 0.135, 0.13, { tilt: Math.PI / 2 }), PAINT.cream, 0);
  return bench.glue();
}
/** Half of the door, hung from its outer edge. */
function leafShape(side: -1 | 1): Promise<THREE.Group> {
  const bench = new Workbench(`shed door ${side}`);
  const planks = 3;
  const { width, height, thick } = LEAF;
  for (let i = 0; i < planks; i++) bench.add("paint", put(board(width / planks - 0.008, height, thick * 0.8, 0.02), -side * ((i + 0.5) / planks) * width, height / 2, 0), i % 2 ? "#7fb6b4" : "#8fc4c0", 0.5);
  for (const y of [0.3, height - 0.22]) bench.add("paint", put(board(width - 0.03, 0.13, thick, 0.025), -side * width * 0.5, y, 0.012), PAINT.cream, 0.5);
  return bench.glue();
}
/** Its pivot is the origin, and it lies to the right. */
function latchShape(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`latch ${color}`);
  bench.add("paint", put(cutOut(roundedShape(LATCH.long, LATCH.high, LATCH.high * 0.42), LATCH.thick, 0.016), LATCH.long / 2 - 0.08, 0, -LATCH.thick / 2), color, 0.3);
  return bench.add("gold", put(plain(new THREE.SphereGeometry(0.036, 18, 12).scale(1, 1, 0.6)), 0, 0, LATCH.thick / 2), "#e0ad45").add("gold", put(plain(new THREE.SphereGeometry(0.05, 20, 14)), LATCH.long - 0.14, 0, LATCH.thick / 2 + 0.01), "#edc25c").glue();
}
/** A hand on a long arm. It comes in from the right. */
function mittenShape(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`mitten ${color}`);
  bench.add("felt", plain(new THREE.SphereGeometry(0.095, 22, 16).scale(1, 0.95, 0.75)), color).add("felt", put(plain(new THREE.SphereGeometry(0.045, 16, 12)), 0.01, 0.09, 0.02), color);
  return bench.add("felt", put(lathed(0.07, 0.07, 0.07, 22, 0.02), 0.1, 0, 0, { lean: Math.PI / 2 }), PAINT.cream).add("felt", put(lathed(0.045, 0.05, 0.42, 18, 0.01), 0.32, 0, -0.02, { lean: Math.PI / 2 }), color).glue();
}
