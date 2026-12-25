import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { posed, Troupe, WOODS } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { board, cord, cutOut, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { besideTheWagon, type Drop, pour } from "./flood.ts";
import { Machine, type MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";
import { crowdOf } from "./sum-checkers.ts";

const BOX = { width: 0.6, height: 0.3, deep: 0.44, x: 0.06, y: 0.62, z: 0.02 };
/** How large the box is before anybody has touched it, after one go, and just before it gives way. */
const SIZES = [1, 1.42, 1.95] as const;
const LEVER = { x: -0.68, up: 1.5, down: 1.02, z: 0.12 };
/** Everybody on the line keeps a copy of the box, and nobody has asked them about the size. */
const CARRIERS = [{ x: 0.78, z: 0.2, color: PAINT.teal }, { x: 1.14, z: -0.02, color: PAINT.yellow }, { x: 0.84, z: -0.42, color: PAINT.pink }] as const;
const CARRIER = 0.66;
const COPY = 0.52;
/** In the box, from the front to the back. The first three are in it from the start, and six after one go. */
const PLACES = [[-0.17, 0.09], [0.02, 0.11], [0.2, 0.08], [-0.09, -0.08], [0.11, -0.09], [0, 0.0]] as const;
const COATS = ["#f0913f", "#8d93a8", "#f7ead2", "#5a5168", "#eba3a8", "#b98350", "#efc652"].map((color) => new THREE.Color(color));

const SIGN: Notice = { lines: [{ text: "ROOM FOR EVERY CAT", size: 112 }], width: 1.24, height: 0.24, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" };
const LARGER: Notice = { lines: [{ text: "BIGGER", size: 82 }], width: 0.3, height: 0.12, paper: "#efb52f", ink: "#3a2f28" };
const COPIES: Notice = { lines: [{ text: "EVERYBODY", size: 60 }, { text: "KEEPS A COPY", size: 60 }], width: 0.38, height: 0.16, paper: "#fff4d8", ink: "#3a2f28" };
const size = (text: string): Notice => ({ lines: [{ text, size: 118 }], width: 0.56, height: 0.17, paper: "#fff4d8", ink: "#c4302a" });
const LETTERS = [size("SIZE S"), size("SIZE M"), size("SIZE XXXXL")] as const;

/** Seconds from the second go on. It swells, and then for a moment nothing happens at all. */
const WHEN = { swollen: 0.75, meows: 1.05, bursts: 1.45, poured: 2.6, lifts: 1.95, lifted: 2.95, looks: 3.2, last: 3.35, over: 4.3 } as const;
const LIFT = 1.7;
/** Metres in front of the wagon at which the hill of cats begins. */
const HILL = { from: 1.95, rows: 11, deep: 0.44, across: 0.42, up: 0.3, wide: 2.95 };
const CAT = 2;

function hillOfCats(mouth: THREE.Vector3): Drop[] {
  const random = new Random("room for every cat");
  const drops: Drop[] = [];
  for (let row = 0; row < HILL.rows; row++) {
    const half = HILL.wide - Math.max(0, row - 5) * 0.1;
    for (let x = -half + (row % 2) * 0.21; x <= half; x += HILL.across) {
      const to = new THREE.Vector3(x + random.range(-0.06, 0.06), 0.08 + row * HILL.up + random.range(-0.05, 0.08), -(HILL.from + row * HILL.deep) + random.range(-0.06, 0.06));
      const leaves = (row / HILL.rows) * 0.75 + random.range(0, 0.3);
      drops.push({ from: mouth, to, turn: { tilt: 0, turn: random.range(-2.6, 2.6), lean: random.range(-0.16, 0.16) }, leaves, seconds: random.range(0.42, 0.62), hop: random.range(0.5, 1), size: CAT * random.range(0.86, 1.12), color: random.pick(COATS) });
    }
  }
  return drops;
}

/** A box with three cats in it, and a handle that makes it bigger. */
export class CatBox extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  private readonly boxes: Crowd;
  private readonly cats: Crowd;
  private readonly troupe: Troupe;
  private readonly notices = new Notices([SIGN, LARGER, COPIES, ...LETTERS]);
  private readonly knob: THREE.Group;
  private readonly isStill: boolean;
  private readonly mouth = new THREE.Vector3();
  private readonly drops = hillOfCats(this.mouth);
  /** It wasn't in a hurry. There is still room on the wagon's television, next to the duck. */
  private readonly last: Drop = { from: new THREE.Vector3(-0.06, 2.9, -0.87), to: new THREE.Vector3(-0.06, 1.15, -0.87), turn: { tilt: 0, turn: 0.1, lean: 0 }, leaves: 0, seconds: 0.5, hop: 0, size: 0.78, color: COATS[0]! };
  private frame = new THREE.Matrix4();
  private time = 0;
  /** Seconds since the last go. */
  private pulled = 9;
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  static async load(sounds: MachineSounds, isStill: boolean): Promise<CatBox> {
    const [troupe, stand, box, cat, knob] = await Promise.all([Troupe.load(["body", "head"], false), standShape(), boxShape(), catShape(), knobShape()]);
    return new CatBox(sounds, isStill, troupe, { stand, box, cat, knob });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, troupe: Troupe, { stand, box, cat, knob }: Record<"stand" | "box" | "cat" | "knob", THREE.Group>) {
    super(sounds);
    [this.isStill, this.troupe] = [isStill, troupe];
    this.boxes = crowdOf(box, 1 + CARRIERS.length);
    this.cats = crowdOf(cat, this.drops.length + 32);
    this.group.add(stand, this.boxes.group, this.cats.group, troupe.group, this.notices.group);
    this.knob = this.moving(knob, LEVER.x, LEVER.up, LEVER.z);
    this.grips.push({
      id: "bigger", on: this.group, object: this.knob, radius: 0.16, enabled: false, verb: "pull", springsBack: true,
      path: (t) => new THREE.Vector3(LEVER.x, LEVER.up + (LEVER.down - LEVER.up) * t, LEVER.z),
      onDone: () => this.pull(),
    });
    this.arrange();
  }
  private pull(): void {
    this.goes++;
    this.pulled = 0;
    this.sounds.ratchet(0.5);
    this.sounds.boing();
    if (this.goes === 2) this.since = 0;
  }
  /** The wagon is here. The cats need to know, to leave it some room. */
  standBefore(z: number): void {
    this.frame = besideTheWagon(this.group, z);
    this.mouth.set(BOX.x, BOX.y + 0.4, BOX.z).applyMatrix4(this.frame.clone().invert());
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= WHEN.over;
  }
  get hasBurst(): boolean {
    return this.since !== null && this.since >= WHEN.bursts;
  }
  /** Metres that the cats have pushed the blanket up. */
  get lifted(): number {
    if (this.since === null || this.since < WHEN.lifts) return 0;
    const t = clamp((this.since - WHEN.lifts) / (WHEN.lifted - WHEN.lifts), 0, 1);
    // In three shoves.
    const shoves = this.isStill ? 0 : Math.sin(t * Math.PI * 6) * 0.035;
    return LIFT * (smoothstep(0, 1, t) + shoves);
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.pulled += dt;
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.grips[0]!.enabled = this.isOpen && this.since === null;
    this.hear((moment) => before !== null && before < moment && this.since! >= moment);
    this.arrange();
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    if (at(0.2)) sounds.creak(0.6);
    if (at(WHEN.meows)) sounds.meow();
    if (at(WHEN.bursts)) {
      sounds.pop(0.6);
      sounds.thump();
    }
    for (const [i, moment] of [1.65, 1.9, 2.1, 2.35, 2.6].entries()) if (at(moment)) sounds.impact(3, 3, "felt", i % 2 ? 0.4 : -0.4);
    if (at(1.8) || at(2.45)) sounds.meow();
    if (at(WHEN.lifts)) sounds.creak(0.9);
    if (at(WHEN.last + this.last.seconds)) {
      sounds.squeak(1.5);
      sounds.meow();
    }
  }
  /** Of the box, and with it of every copy. */
  private get grown(): number {
    if (this.goes === 0) return SIZES[0];
    const grows = (from: number, to: number, seconds: number, since: number) => {
      const t = clamp(since / seconds, 0, 1);
      return from + (to - from) * (this.isStill ? smoothstep(0, 1, t) : 1 - Math.cos(t * Math.PI * 2.5) * (1 - t) ** 1.6);
    };
    if (this.since === null) return grows(SIZES[0], SIZES[1], 0.7, this.pulled);
    const shivers = this.isStill || this.since < WHEN.swollen ? 0 : Math.sin(this.since * 34) * 0.012;
    return grows(SIZES[1], SIZES[2], WHEN.swollen, this.since) + shivers;
  }

  private arrange(): void {
    const { boxes, cats, troupe, notices, since } = this;
    for (const crowd of [boxes, cats, troupe, notices]) crowd.begin();
    notices.show(SIGN, posed(this.matrix, 0.02, 2.0, -0.3));
    // On the box itself, the wagon's lamp would be in front of it.
    const jumps = this.isStill ? 0 : Math.exp(-this.pulled * 8) * 0.25;
    notices.show(LETTERS[this.goes]!, posed(this.matrix, 0.02, 1.76, -0.28, { size: 1 + jumps }));
    notices.show(LARGER, posed(this.matrix, LEVER.x, 0.84, LEVER.z + 0.03, { size: 1.35 }));
    if (!this.hasBurst) notices.show(COPIES, posed(this.matrix, 0.92, 0.09, 0.52, { tilt: -0.3 }));
    // Whatever was in the way is under the cats now.
    const flat = since === null ? 0 : smoothstep(WHEN.bursts, WHEN.bursts + 0.16, since);
    const { grown } = this;
    this.drawBox(posed(new THREE.Matrix4(), BOX.x, BOX.y, BOX.z), grown, flat, true);
    for (const [i, carrier] of CARRIERS.entries()) this.drawCarrier(i, carrier, grown, flat);
    if (this.hasBurst) {
      const looks = smoothstep(WHEN.looks, WHEN.looks + 0.22, since!);
      // All of them, at the same moment, at whoever pulled the handle.
      pour(cats, this.drops, since! - WHEN.bursts, this.frame, this.isStill, ({ to, turn }) => turn.turn + (Math.atan2(-to.x, 0.55 - to.z) - turn.turn) * looks);
      pour(cats, [this.last], since! - WHEN.last, this.frame, this.isStill);
    }
    for (const crowd of [boxes, cats, troupe, notices]) crowd.end();
  }
  private drawBox(at: THREE.Matrix4, grown: number, flat: number, isTheBox: boolean): void {
    this.boxes.add(at.clone().multiply(posed(this.matrix, 0, 0, 0, { size: [grown * (1 + flat * 0.12), grown * (1 - flat * 0.92), grown * (1 + flat * 0.12)] })), this.color.set("#fff"));
    if (flat > 0) return;
    const isIn = this.goes === 0 ? 3 : PLACES.length;
    for (const [i, [x, z]] of PLACES.slice(0, isTheBox ? isIn : Math.min(isIn, this.goes === 0 ? 1 : 3)).entries()) {
      const isNew = i >= 3 || (!isTheBox && i > 0);
      const comes = isNew && this.goes === 1 ? clamp((this.pulled - 0.35 - (i % 3) * 0.16) / 0.25, 0, 1) : 1;
      if (comes === 0) continue;
      const bobs = this.isStill ? 0 : Math.max(0, Math.sin(this.time * 1.9 + i * 2.2)) ** 5 * 0.03;
      const up = BOX.height * 0.5 * grown - (1 - comes) * 0.2 + bobs + (i >= 3 ? 0.05 : 0);
      this.cats.add(at.clone().multiply(posed(this.matrix, x * grown, up, z * grown, { turn: Math.sin(this.time * 0.7 + i * 1.7) * 0.35, size: 1.12 + (grown - 1) * 0.35 })), COATS[(i * 3 + (isTheBox ? 0 : 2)) % COATS.length]);
    }
  }
  private drawCarrier(i: number, { x, z, color }: (typeof CARRIERS)[number], grown: number, flat: number): void {
    const { troupe } = this;
    // The larger the box, the shorter the carrier.
    const sinks = clamp((grown - 1) * 0.34, 0, 0.4) + flat * 0.2;
    const sways = this.isStill ? 0 : Math.sin(this.time * 1.6 + i * 2) * 0.03 * grown;
    const root = posed(new THREE.Matrix4(), x, 0, z, { lean: sways, turn: -0.1, size: [CARRIER * (1 + sinks * 0.4), CARRIER * (1 - sinks), CARRIER * (1 + sinks * 0.4)] });
    troupe.add("body", root, this.color.set(color));
    const head = root.multiply(posed(this.matrix, 0, 0.68, 0));
    troupe.add("head", head, this.color.set(WOODS[(i + 1) % WOODS.length]!));
    const top = new THREE.Vector3(0, 0.33, 0).applyMatrix4(head);
    this.drawBox(posed(new THREE.Matrix4(), top.x, top.y, top.z, { lean: sways * 1.5, size: COPY }), grown, flat, false);
  }
  override dispose(): void {
    for (const each of [this.boxes, this.cats, this.troupe, this.notices]) each.dispose();
    super.dispose();
  }
}

async function standShape(): Promise<THREE.Group> {
  const bench = new Workbench("room for every cat");
  bench.add("paint", put(board(0.92, 0.05, 0.62, 0.014), BOX.x, BOX.y - 0.025, BOX.z), PAINT.cream, 0.5);
  for (let i = 0; i < 5; i++) bench.add("paint", put(board(0.17, BOX.y - 0.05, 0.03, 0.008), BOX.x + (i - 2) * 0.176, (BOX.y - 0.05) / 2, BOX.z + 0.27), i % 2 ? PAINT.cream : PAINT.blue, 0.5);
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.016, 0.016, 2.08, 10), 0.02 + side * 0.54, 1.04, -0.33));
  // A slot for the handle to go down in, with an arrow beside it.
  for (const side of [-1, 1]) bench.add("wood", put(board(0.045, 1.62, 0.05, 0.01), LEVER.x + side * 0.042, 0.81, LEVER.z - 0.03));
  bench.add("wood", put(board(0.2, 0.05, 0.07, 0.012), LEVER.x, 1.63, LEVER.z - 0.03)).add("paint", put(board(0.36, 0.05, 0.3, 0.014), LEVER.x, 0.025, LEVER.z - 0.03), PAINT.blue, 0.5);
  const arrow = new THREE.Shape([[-0.018, 0.12], [0.018, 0.12], [0.018, 0], [0.05, 0], [0, -0.08], [-0.05, 0], [-0.018, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
  bench.add("paint", put(cutOut(arrow, 0.012, 0.002), LEVER.x + 0.13, 1.24, LEVER.z - 0.02), PAINT.red, 0.1);
  const stand = await bench.glue();
  markMoving(stand);
  return stand;
}
function knobShape(): Promise<THREE.Group> {
  const bench = new Workbench("bigger").add("gold", put(lathed(0.018, 0.018, 0.12, 12), 0, 0, 0.03, { tilt: Math.PI / 2 }), "#d8a848");
  return bench.add("paint", put(plain(new THREE.SphereGeometry(0.1, 24, 16)), 0, 0, 0.12), PAINT.red, 0.2).glue();
}
/** Its foot is on y = 0, and its lid is open. */
function boxShape(): Promise<THREE.Group> {
  const { width, height, deep } = BOX;
  const bench = new Workbench("a box for cats").add("card", put(board(width, 0.012, deep, 0.004), 0, 0.006, 0));
  for (const side of [-1, 1]) {
    bench.add("card", put(board(width, height, 0.014, 0.004), 0, height / 2, (side * deep) / 2)).add("card", put(board(0.014, height, deep, 0.004), (side * width) / 2, height / 2, 0));
    bench.add("card", put(board(0.014, 0.17, deep * 0.96, 0.004), side * (width / 2 + 0.05), height + 0.055, 0, { lean: -side * 0.75 }));
  }
  return bench.add("card", put(board(width * 0.96, 0.13, 0.014, 0.004), 0, height - 0.03, deep / 2 + 0.045, { tilt: -0.6 })).glue();
}
/** A quarter of a metre tall, sits on y = 0, and faces +z. White wherever it takes the colour of its coat. */
function catShape(): Promise<THREE.Group> {
  const bench = new Workbench("one of very many cats");
  const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep] = [1, 1, 1], round = 12) => put(plain(new THREE.SphereGeometry(radius, round, Math.round(round * 0.7)).scale(wide!, high!, deep!)), x, y, z);
  bench.add("paint", ball(0.074, 0, 0.066, 0, [0.95, 1.05, 0.95]), "#e6e0dc", 0).add("paint", ball(0.074, 0, 0.165, 0.008, [1.1, 0.9, 0.92], 14), "#e6e0dc", 0);
  bench.add("paint", ball(0.046, 0, 0.066, 0.036, [0.9, 1.15, 0.8]), "#ffffff", 0);
  for (const side of [-1, 1]) {
    bench.add("paint", put(plain(new THREE.ConeGeometry(0.03, 0.062, 7)), side * 0.047, 0.24, 0.002, { lean: -side * 0.24 }), "#e6e0dc", 0);
    bench.add("paint", ball(0.02, side * 0.03, 0.013, 0.062, [1, 0.75, 1.3], 8), "#ffffff", 0).add("paint", ball(0.021, side * 0.015, 0.148, 0.066, [1, 0.8, 0.7], 8), "#ffffff", 0);
    bench.add("gloss", ball(0.0135, side * 0.03, 0.178, 0.067, [1, 1.35, 0.6], 8), "#17120f");
  }
  return bench.add("gloss", ball(0.01, 0, 0.162, 0.08, [1.2, 0.8, 0.8], 7), "#a3303f").add("paint", cord([[0.03, 0.015, -0.055], [0.085, 0.02, -0.035], [0.1, 0.055, 0.0], [0.088, 0.09, 0.012]], 0.0135, 8), "#e6e0dc", 0).glue();
}
