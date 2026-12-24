import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { place } from "../../world/assets.ts";
import { board, cutOut, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const PICTURES = ["boot", "star", "fish", "moon", "key"] as const;
const COLORS = ["red", "blue", "green", "orange"] as const;
/** The picture that stands for the fingerprint of a block. */
export interface Stamp {
  picture: (typeof PICTURES)[number];
  color: (typeof COLORS)[number];
}

/** The pictures of blocks that follow each other. No two neighbours have the same one, and its colour is the first byte of the real hash. */
export const stampsOf = (hashes: readonly string[]): Stamp[] => hashes.map((hash, i) => ({ picture: PICTURES[i % PICTURES.length]!, color: COLORS[parseInt(hash.replace(/^0x/, "").slice(0, 2), 16) % COLORS.length]! }));

const SIZE = { width: 0.42, height: 0.41, depth: 0.14 };
const PICTURE_SCALE = 1.95;
/** Wood never quite meets wood. */
const GAP = 0.004;
const RACK = { y: 0.17, z: -0.13 };
const BULBS_PER_BLOCK = 2;
const TRAIN_SCALE = 1.5;
const RAT_SCALE = 5.7;
/** The street rat is nearly black, and here he has to be seen from three metres away. */
const RAT_LIGHTER = 3.2;
const LAMP = new THREE.Color("#ffb65a");
const ALARM = new THREE.Color("#ff3a22");

function picture(name: Stamp["picture"]): THREE.Shape {
  const shape = new THREE.Shape();
  if (name === "star") {
    for (let i = 0; i < 10; i++) {
      const [r, angle] = [i % 2 ? 0.034 : 0.078, Math.PI / 2 + (i / 10) * Math.PI * 2];
      if (i) shape.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
      else shape.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
    }
    return shape;
  }
  if (name === "fish") {
    shape.moveTo(-0.082, 0.004).quadraticCurveTo(-0.03, 0.064, 0.03, 0.012).lineTo(0.08, 0.05).quadraticCurveTo(0.062, 0, 0.08, -0.046).lineTo(0.03, -0.008).quadraticCurveTo(-0.03, -0.056, -0.082, 0.004);
    return shape;
  }
  if (name === "moon") return shape.absarc(0.016, 0, 0.078, Math.PI * 0.3, Math.PI * 1.7, false).quadraticCurveTo(-0.017, 0, 0.062, 0.063) as THREE.Shape;
  if (name === "key") {
    shape.moveTo(0.004, 0.012).absarc(-0.04, 0, 0.044, 0.28, Math.PI * 2 - 0.28, false);
    shape.lineTo(0.03, -0.012).lineTo(0.03, -0.044).lineTo(0.048, -0.044).lineTo(0.048, -0.012).lineTo(0.06, -0.012).lineTo(0.06, -0.05).lineTo(0.082, -0.05).lineTo(0.082, 0.012).lineTo(0.004, 0.012);
    shape.holes.push(new THREE.Path().absarc(-0.044, 0, 0.018, 0, Math.PI * 2, true) as THREE.Path);
    return shape;
  }
  return shape.moveTo(-0.045, 0.08).lineTo(0.018, 0.08).lineTo(0.02, -0.006).quadraticCurveTo(0.078, -0.012, 0.078, -0.05).lineTo(0.078, -0.072).lineTo(-0.045, -0.072).lineTo(-0.045, 0.08);
}

/** What of an outline is on one side of its middle. */
function halfOf(shape: THREE.Shape, side: "left" | "right"): THREE.Shape {
  const points = shape.getPoints(14);
  const isIn = ({ x }: THREE.Vector2) => (side === "left" ? x <= 0 : x >= 0);
  const kept: THREE.Vector2[] = [];
  for (const [i, point] of points.entries()) {
    const before = points[(i + points.length - 1) % points.length]!;
    if (isIn(point) !== isIn(before)) kept.push(before.clone().lerp(point, -before.x / (point.x - before.x)));
    if (isIn(point)) kept.push(point);
  }
  const half = new THREE.Shape(kept);
  if (side === "left") half.holes.push(...shape.holes);
  return half;
}

/**
 * A box with a face, and half a picture at each end. The half on its right is the start of its own picture, and
 * the half on its left is the end of the one before it, so two boxes only make a picture if they belong together.
 */
async function box(before: Stamp, own: Stamp): Promise<THREE.Group> {
  const { width, height, depth } = SIZE;
  const bench = new Workbench(`${before.picture}${before.color}${own.picture}${own.color}`);
  const front = depth / 2;
  bench.add("paint", put(board(width, height, depth, 0.01), 0, height / 2, 0), PAINT[own.color], 0.5);
  bench.add("paint", put(board(width, height - 0.055, 0.012, 0.004), 0, height / 2, front), PAINT.cream, 0.2);
  for (const [end, side, { picture: name, color }] of [[-1, "right", before], [1, "left", own]] as const) {
    const half = cutOut(halfOf(picture(name), side), 0.02, 0.003).scale(PICTURE_SCALE, PICTURE_SCALE, 1);
    bench.add("paint", put(half, (end * width) / 2, height / 2, front + 0.002), PAINT[color], 0.15);
    if (name === "fish" && side === "left") bench.add("gloss", put(plain(new THREE.SphereGeometry(0.009, 12, 8)), (end * width) / 2 - 0.086, height / 2 + 0.022, front + 0.02), "#17120f");
  }
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.016, 16, 12).scale(1, 1.3, 0.6)), side * 0.036, height / 2 + 0.03, front + 0.01), "#17120f");
  bench.add("matt", put(plain(new THREE.TorusGeometry(0.02, 0.005, 6, 14, Math.PI)), 0, height / 2 - 0.008, front + 0.009, { lean: Math.PI }), "#5b2c1e");
  return bench.glue();
}
/** An engine and two wagons, made of nothing but light. Its nose is at x = 0 and its wheels stand on y = 0. */
async function trainOfLight(): Promise<THREE.Group> {
  const bench = new Workbench("train of light");
  const wheels = (x: number) => {
    for (const side of [-1, 1]) bench.add("paint", put(lathed(0.022, 0.022, 0.012, 18, 0.003), x, 0.022, side * 0.034, { tilt: Math.PI / 2 }), "#fff");
  };
  bench.add("paint", put(board(0.17, 0.02, 0.062, 0.004), -0.085, 0.04, 0), "#fff");
  bench.add("paint", put(lathed(0.029, 0.029, 0.1, 20, 0.004), -0.055, 0.078, 0, { lean: Math.PI / 2 }), "#fff");
  bench.add("paint", put(lathed(0.018, 0.011, 0.045, 16, 0.003), -0.03, 0.125, 0), "#fff");
  bench.add("paint", put(board(0.055, 0.08, 0.06, 0.005), -0.138, 0.09, 0), "#fff");
  bench.add("paint", put(board(0.075, 0.012, 0.076, 0.004), -0.138, 0.136, 0), "#fff");
  for (const x of [-0.035, -0.135]) wheels(x);
  for (const x of [-0.25, -0.38]) {
    bench.add("paint", put(board(0.1, 0.05, 0.062, 0.005), x, 0.06, 0), "#fff").add("paint", put(board(0.04, 0.01, 0.014, 0.002), x + 0.066, 0.045, 0), "#fff");
    for (const side of [-1, 1]) wheels(x + side * 0.03);
  }
  const train = await bench.glue();
  const light = new THREE.MeshStandardMaterial({ color: "#ffcf7a", emissive: "#ff9b38", emissiveIntensity: 0.75, roughness: 0.5 });
  train.traverse((node) => {
    if (node instanceof THREE.Mesh) [node.material, node.castShadow] = [light, false];
  });
  return train;
}
/** Two red cheeks, for whoever has been pulled about. */
const cheeks = () => {
  const bench = new Workbench("cheeks");
  for (const side of [-1, 1]) bench.add("felt", put(lathed(0.024, 0.024, 0.008, 20, 0.002), side * 0.062, SIZE.height / 2 - 0.008, SIZE.depth / 2 + 0.008, { tilt: Math.PI / 2 }), "#f0301c");
  return bench.glue();
};

interface Block {
  object: THREE.Group;
  cheeks: THREE.Group;
  /** How red they are, 0 to 1. */
  blush: number;
  /** Null if it was there all along. */
  grip: Grip | null;
  isIn: boolean;
}
export type ChainState = "building" | "built" | "pulled" | "settled";
/** When things happen after the rat turns up, in seconds. */
const VISIT = { there: 1, pulls: 1.4, letsGo: 2.9, leaves: 3.15, gone: 4 };
/** Seconds the light takes to run from one end to the other. */
const LIGHT_RUN = 1.9;
/** The old one he picks: the first one the player put in. */
const PULLED = 1;

/** Whether a block takes it badly when another one is pulled: only those that came after it do. */
export const minds = (block: number, pulled: number): boolean => block > pulled;

/** Boxes in a rack, each holding half of a picture that the next one finishes. Three of them are still to go in, one after the other. */
export class StampChain extends Machine {
  state: ChainState = "building";
  /** Where the light is that runs through all of them once they are in, from 0 to 1. Null: nowhere. */
  light: number | null = null;
  private readonly blocks: Block[];
  private readonly rat: THREE.Group;
  private readonly train: THREE.Group;
  private readonly bulbs: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly warmth: number[];
  private isOpen = false;
  private since = 0;
  private alarm = 0;

  /** `stamps` are of as many blocks as the rack has, and of the one before them. */
  static async load(sounds: MachineSounds, stamps: readonly Stamp[]): Promise<StampChain> {
    const count = stamps.length - 1;
    const width = count * (SIZE.width + GAP);
    const rack = new Workbench("rack");
    rack.add("paint", put(board(width + 0.12, 0.05, 0.2, 0.014), 0, RACK.y - 0.026, RACK.z), PAINT.teal, 0.6);
    rack.add("paint", put(board(width + 0.12, 0.05, 0.025, 0.008), 0, RACK.y - 0.012, RACK.z + 0.105), PAINT.navy, 0.5);
    rack.add("paint", put(board(width + 0.12, 0.34, 0.03, 0.012), 0, RACK.y + 0.12, RACK.z - 0.09), PAINT.navy, 0.5);
    for (const side of [-1, 1]) {
      rack.add("paint", put(board(0.05, 0.42, 0.22, 0.014), side * (width / 2 + 0.03), RACK.y + 0.06, RACK.z), PAINT.red, 0.7);
      rack.add("wood", put(lathed(0.035, 0.04, RACK.y - 0.04, 18), side * width * 0.32, (RACK.y - 0.05) / 2, RACK.z));
    }
    const [frame, rat, train, ...made] = await Promise.all([rack.glue(), place("street_rat", { scale: RAT_SCALE }), trainOfLight(), ...stamps.slice(1).map(async (own, i) => ({ object: await box(stamps[i]!, own), cheeks: await cheeks() }))]);
    return new StampChain(sounds, { frame, rat, train }, made);
  }
  private constructor(sounds: MachineSounds, { frame, rat, train }: { frame: THREE.Group; rat: THREE.Group; train: THREE.Group }, made: Pick<Block, "object" | "cheeks">[]) {
    super(sounds);
    this.group.add(frame);
    const loose = made.length - 2;
    this.blocks = made.map(({ object, cheeks }, i) => {
      object.add(cheeks);
      cheeks.scale.setScalar(1e-3);
      const isLoose = i > 0 && i <= loose;
      this.moving(object, ...(isLoose ? new THREE.Vector3((((i * 2) % loose) - (loose - 1) / 2) * 0.62, 0.03, 0.17) : this.slot(i, made.length)).toArray());
      if (isLoose) object.quaternion.copy(LYING);
      const block: Block = { object, cheeks, blush: 0, grip: null, isIn: !isLoose };
      if (isLoose) this.grips.push((block.grip = this.grip(block, i)));
      return block;
    });
    for (let i = 1; i <= loose; i++) this.sockets.push({ id: `slot-${i}`, on: this.group, at: this.slot(i), accepts: ({ id }) => this.gap === i && id === `block-${i}` });
    [this.rat, this.train] = [this.moving(rat, 0, 0, 0), this.moving(train, 0, 0, 0)];
    this.rat.visible = this.train.visible = false;
    rat.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const material = (node.material as THREE.MeshStandardMaterial).clone();
      material.color.multiplyScalar(RAT_LIGHTER);
      node.material = material;
    });

    const count = made.length * BULBS_PER_BLOCK;
    this.warmth = Array.from({ length: count }, () => 0);
    this.bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0135, 14, 10), new THREE.MeshBasicMaterial(), count);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < count; i++) this.bulbs.setMatrixAt(i, matrix.makeTranslation(this.alongAt((i + 0.5) / count), RACK.y - 0.012, RACK.z + 0.122));
    this.bulbs.frustumCulled = false;
    this.group.add(this.bulbs);
    this.glow(0);
  }
  private slot(i: number, count = this.blocks.length): THREE.Vector3 {
    return new THREE.Vector3((i - (count - 1) / 2) * (SIZE.width + GAP), RACK.y, RACK.z);
  }
  private alongAt(share: number): number {
    return (share - 0.5) * this.blocks.length * (SIZE.width + GAP);
  }
  /** The first place that is still empty: the only one that anything goes in. */
  private get gap(): number | null {
    const gap = this.blocks.findIndex(({ isIn }) => !isIn);
    return gap < 0 ? null : gap;
  }
  private grip(block: Block, slot: number): Grip {
    return {
      id: `block-${slot}`, on: this.group, object: block.object, radius: 0.2, enabled: false, verb: "carry", mass: 0.6, sockets: this.sockets,
      onDrop: (socket) => {
        if (!socket) return;
        this.sounds.tock(slot - 1);
        this.settle(slot);
      },
    };
  }
  private settle(slot: number): void {
    const block = this.blocks[slot]!;
    block.object.position.copy(this.slot(slot));
    block.object.quaternion.identity();
    block.isIn = true;
    this.offerNext();
    if (this.gap !== null) return;
    this.state = "built";
    this.since = 0;
  }
  /** From now on they can be picked up. */
  open(): void {
    this.isOpen = true;
    this.offerNext();
  }
  /** Only the one that fits can be picked up, so there is nothing to work out. */
  private offerNext(): void {
    for (const [i, { grip }] of this.blocks.entries()) if (grip) grip.enabled = this.isOpen && i === this.gap;
  }
  /** Which grip goes where next. */
  get next(): { grip: Grip; to: Socket } | null {
    const { gap } = this;
    return gap === null || !this.isOpen ? null : { grip: this.blocks[gap]!.grip!, to: this.sockets[gap - 1]! };
  }
  /** How many of them are in, of those that weren't. */
  get done(): number {
    return this.blocks.filter(({ grip, isIn }) => grip && isIn).length;
  }
  /** The light has been through all of them. */
  get isLit(): boolean {
    return this.state !== "building" && this.light === null && this.since > LIGHT_RUN;
  }
  /** Where the light is that runs through them, in the group: a little in front. */
  lightAt(into: THREE.Vector3): THREE.Vector3 {
    return into.set(this.alongAt(this.light ?? 0), RACK.y + SIZE.height + 0.16, RACK.z + 0.24);
  }

  /** A rat comes to pull at an old one. */
  pull(): void {
    if (this.state !== "built") return;
    this.state = "pulled";
    this.since = 0;
    this.rat.visible = true;
  }
  /** All in, and quiet, whoever did it. */
  finish(): void {
    for (const [i, { object }] of this.blocks.entries()) {
      object.position.copy(this.slot(i));
      object.quaternion.identity();
      if (!this.blocks[i]!.isIn) this.settle(i);
    }
    this.state = "settled";
    this.light = null;
    this.rat.visible = this.train.visible = false;
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.state === "built") this.runLight(at);
    if (this.state === "pulled") this.visit(dt, at);
    for (const [i, block] of this.blocks.entries()) {
      const isUpset = this.state === "pulled" && minds(i, PULLED) && this.since > this.hears(i) && this.since < VISIT.letsGo + (i - PULLED) * 0.1;
      const rate = isUpset ? 9 : 1.6;
      block.blush = approach(block.blush, isUpset ? 1 : 0, rate, dt);
      block.cheeks.scale.setScalar(Math.max(1e-3, block.blush * 1.15));
      if (!block.isIn || (this.state !== "pulled" && this.state !== "settled") || i === PULLED) continue;
      const shiver = isUpset ? 1 : block.blush * 0.25;
      block.object.rotation.z = Math.sin(this.since * 43 + i * 2) * 0.034 * shiver;
      block.object.position.y = RACK.y + Math.abs(Math.sin(this.since * 31 + i)) * 0.016 * shiver;
    }
    const isAlarmed = this.state === "pulled" && this.since > VISIT.pulls && this.since < VISIT.letsGo;
    this.alarm = approach(this.alarm, isAlarmed ? 1 : 0, isAlarmed ? 10 : 2.5, dt);
    this.glow(dt);
  }
  /** When a block notices: the one next to it first. */
  private hears(block: number): number {
    return VISIT.pulls + 0.12 + (block - PULLED - 1) * 0.16;
  }
  /** It goes from the oldest to the newest, and each of them jumps a little once it is past. */
  private runLight(at: (moment: number) => boolean): void {
    const share = this.since / LIGHT_RUN;
    this.light = share < 1 ? share : null;
    const { train } = this;
    train.visible = share < 1;
    train.position.set(this.alongAt(share * 1.18), RACK.y + SIZE.height + Math.abs(Math.sin(share * 60)) * 0.004, RACK.z);
    train.scale.setScalar(TRAIN_SCALE * Math.max(1e-3, Math.min(smoothstep(0, 0.12, share), 1 - smoothstep(0.88, 1, share))));
    for (const [i, { object }] of this.blocks.entries()) {
      const [from, to] = [((i + 0.5) / this.blocks.length) * LIGHT_RUN, ((i + 1) / this.blocks.length) * LIGHT_RUN + 0.4];
      if (at(from + 1e-4)) this.sounds.tock(i);
      object.position.y = RACK.y + Math.sin(clamp((this.since - from) / (to - from), 0, 1) * Math.PI) * 0.02;
    }
  }
  private visit(dt: number, at: (moment: number) => boolean): void {
    const { rat, since } = this;
    // Along the top of them, where everybody can see him, from the newest to the oldest.
    const top = RACK.y + SIZE.height;
    const start = this.alongAt(1) + 0.32;
    const stand = this.slot(PULLED - 1).x - 0.02;
    const [inward, outward] = [smoothstep(0, VISIT.there, since), smoothstep(VISIT.leaves, VISIT.gone, since)];
    const along = inward - outward;
    const isRunning = since < VISIT.there || since > VISIT.leaves;
    // Onto the last one is a jump, and so is off it.
    const jump = Math.sin(clamp(along / 0.2, 0, 1) * Math.PI) * 0.12 - (1 - smoothstep(0, 0.2, along)) * 0.3;
    rat.position.set(start + (stand - start) * along, top + jump + (isRunning ? Math.abs(Math.sin(since * 24)) * 0.02 : 0), RACK.z);
    rat.rotation.y = approach(rat.rotation.y, since < VISIT.there ? -Math.PI / 2 : Math.PI / 2, 14, dt);

    // He leans back, and it comes up as far as the width of a finger.
    const pull = smoothstep(VISIT.pulls, VISIT.pulls + 0.3, since) * (1 - smoothstep(VISIT.letsGo, VISIT.letsGo + 0.12, since));
    const tug = pull * (0.75 + 0.25 * Math.sin(since * 13));
    const { object } = this.blocks[PULLED]!;
    object.position.y = RACK.y + tug * 0.075;
    object.rotation.z = tug * 0.07;
    rat.position.x -= tug * 0.05;
    rat.rotation.x = -tug * 0.35;
    if (at(VISIT.there)) this.sounds.squeak(1.6);
    if (at(VISIT.pulls)) this.sounds.creak(1.4);
    for (let i = PULLED + 1; i < this.blocks.length; i++) if (at(this.hears(i))) this.sounds.rattle(5, 1, "wood");
    if (at(VISIT.letsGo + 0.1)) this.sounds.thump();
    if (at(VISIT.leaves - 0.15)) this.sounds.squeak(1.5);
    if (since < VISIT.gone) return;
    rat.visible = false;
    this.state = "settled";
  }

  private glow(dt: number): void {
    const count = this.warmth.length;
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const place = (i + 0.5) / count;
      const isLit = this.state !== "building" && (this.light === null || this.light >= place);
      const near = this.light === null ? 0 : clamp(1 - Math.abs(this.light - place) * 6, 0, 1);
      this.warmth[i] = approach(this.warmth[i]!, isLit ? 0.55 : 0.02, 12, dt);
      const isAfter = minds(Math.floor(i / BULBS_PER_BLOCK), PULLED);
      const flicker = isAfter ? this.alarm : 0;
      color.copy(LAMP).lerp(ALARM, flicker).multiplyScalar((this.warmth[i]! + near * 1.2) * 2.4 * (1 - flicker * (0.3 + 0.3 * Math.sin(this.since * 30 + i))));
      this.bulbs.setColorAt(i, color);
    }
    this.bulbs.instanceColor!.needsUpdate = true;
  }
  override dispose(): void {
    super.dispose();
    this.bulbs.dispose();
    this.bulbs.material.dispose();
  }
}
/** Leaning back, so that both pictures can be seen from above. */
const LYING = turned(-0.9);
