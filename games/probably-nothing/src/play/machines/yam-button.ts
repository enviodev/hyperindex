import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { posed, Troupe, WOODS } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { board, cord, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { besideTheWagon, type Drop, pour } from "./flood.ts";
import { Machine, type MachineSounds } from "./machine.ts";
import { type Notice, Notices } from "./notices.ts";
import { crowdOf } from "./sum-checkers.ts";

/** On the side of the line, where a tall screen still has room for it. */
const BUTTON = { x: -0.7, y: 1.2, z: 0.2, dips: 0.045 };
/** They have as many yams as everybody has, and they carry them on their heads. */
const OWNERS = [{ x: 0.02, color: PAINT.teal }, { x: 0.4, color: PAINT.pink }, { x: 0.78, color: PAINT.yellow }] as const;
/** On a step, so that the wagon's own things aren't in front of them. */
const OWNER = { size: 0.6, y: 0.4, z: 0.12 };
/** The only one there is. */
const LUNCH = { x: -0.32, y: 1.47, z: -0.2, price: 1.2 };
/** Where the yams carry it: the top of the hill, metres from the middle of the line and the wagon. */
const SUMMIT = { x: 0.3, y: 1.8, z: -3.5, size: 1.9 };
const SHELF = { width: 0.86, x: 0.46, y: 1.55, z: -0.3, deep: 0.24, bends: 0.34 };
const YAM = 0.95;

const SIGN: Notice = { lines: [{ text: "A MILLION YAMS EACH.", size: 100 }, { text: "FREE.", size: 128 }], width: 1.2, height: 0.34, paper: "#fff4d8", ink: "#31508a", frame: "#c93c2c" };
const price = (text: string): Notice => ({ lines: [{ text: "SANDWICH", size: 54 }, { text, size: 74 }], width: 0.4, height: 0.19, paper: "#efb52f", ink: "#3a2f28", frame: "#c4302a" });

/** Seconds from the second go on. Everything doubles, a little sooner every time. */
const WHEN = { carries: 1.35, carried: 2.45, bulges: 1.3, bulged: 2.1, settles: 2.5, settled: 2.85, last: 3, over: 4.3 } as const;
/** What a sandwich costs, and from when. The first two are for before and after the first go. */
const PRICES = [
  { says: price("1 YAM"), at: 0 },
  { says: price("2 YAMS"), at: 0 },
  { says: price("4 YAMS"), at: 0.12 },
  { says: price("8 YAMS"), at: 0.52 },
  { says: price("64 YAMS"), at: 0.88 },
  { says: price("4,096 YAMS"), at: 1.2 },
  { says: price("A MILLION YAMS"), at: 1.5 },
  { says: price("A MILLION AND 1"), at: WHEN.last + 0.5 },
] as const;
const LANDS_LAST = WHEN.last + 0.45;
const BULGE = 0.62;
/** Metres that the blanket comes down again, onto the hill. */
const SINKS = 0.75;
/** Metres in front of the wagon at which the hill begins. */
const HILL = { from: 1.75, rows: 17, deep: 0.31, across: 0.4, up: 0.195, wide: 3 };
const POURS = { from: 0.25, seconds: 1.75 };
const SKINS = ["#ffffff", "#f3d5c4", "#e2b9c4", "#ffe6b8"].map((color) => new THREE.Color(color));
const SHADE = new THREE.Color("#a87a68");

/** They come out of nowhere, just under the blanket. The lowest first, and twice as many of them every time. */
function hillOfYams(): Drop[] {
  const random = new Random("a million yams each");
  const places: Omit<Drop, "leaves">[] = [];
  for (let row = 0; row < HILL.rows; row++) {
    for (let x = -HILL.wide + (row % 2) * 0.2; x <= HILL.wide; x += HILL.across) {
      const top = Math.min(3.35, 0.1 + row * HILL.up + 0.35 * Math.exp(-((x / 1.6) ** 2)) * (row / HILL.rows));
      const to = new THREE.Vector3(x + random.range(-0.07, 0.07), top + random.range(-0.03, 0.05), -(HILL.from + row * HILL.deep) + random.range(-0.05, 0.05));
      const from = new THREE.Vector3(to.x * 0.8, random.range(3.4, 3.7), to.z + random.range(-0.2, 0.2));
      places.push({ from, to, turn: { tilt: random.range(-0.3, 0.15), turn: random.range(-0.7, 0.7), lean: random.range(-0.6, 0.6) }, seconds: 0.3 + (from.y - to.y) * 0.08, hop: 0, size: random.range(1.55, 1.95), color: random.pick(SKINS) });
    }
  }
  places.sort((one, other) => one.to.y - other.to.y);
  const leaves = (i: number) => POURS.from + (POURS.seconds * Math.log2(1 + i)) / Math.log2(places.length);
  const drops: Drop[] = places.map((place, i) => ({ ...place, leaves: leaves(i) }));
  // Bigger and darker ones behind them, or the hall could be seen between two yams. These come up from below, once there is something in front of them.
  for (let row = 1; row < HILL.rows; row += 2) {
    const to = new THREE.Vector3(0, Math.min(3, row * HILL.up - 0.22), -(HILL.from + row * HILL.deep) - 0.3);
    const isCovered = leaves(places.findIndex((place) => place.to.y >= to.y)) + 0.45;
    for (let x = -HILL.wide; x <= HILL.wide; x += 0.85) drops.push({ from: to.clone().setX(x).setY(to.y - 1.4), to: to.clone().setX(x), turn: { tilt: 0, turn: x, lean: x * 7 }, leaves: isCovered, seconds: 0.35, hop: 0, size: 4.4, color: SHADE });
  }
  return drops;
}

/** A button that gives everybody more yams, and the one sandwich that they would all like to buy with them. */
export class YamButton extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  private readonly yams: Crowd;
  private readonly troupe: Troupe;
  private readonly notices = new Notices([SIGN, ...PRICES.map(({ says }) => says)]);
  private readonly dome: THREE.Group;
  private readonly lunch: THREE.Group;
  private readonly plank: { mesh: THREE.Mesh; straight: Float32Array };
  private readonly isStill: boolean;
  private readonly drops = hillOfYams();
  /** It ends up on the sandwich. */
  private readonly last: Drop;
  private frame = new THREE.Matrix4();
  private time = 0;
  /** Seconds since the last go. */
  private pressed = 9;
  private sags = -1;
  private readonly matrix = new THREE.Matrix4();
  private readonly color = new THREE.Color();

  static async load(sounds: MachineSounds, isStill: boolean): Promise<YamButton> {
    const [troupe, stand, yam, dome, plank, lunch] = await Promise.all([Troupe.load(["body", "head"], false), standShape(), yamShape(), domeShape(), plankShape(), lunchShape()]);
    return new YamButton(sounds, isStill, troupe, { stand, yam, dome, plank, lunch });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, troupe: Troupe, { stand, yam, dome, plank, lunch }: Record<"stand" | "yam" | "dome" | "plank" | "lunch", THREE.Group>) {
    super(sounds);
    [this.isStill, this.troupe] = [isStill, troupe];
    this.yams = crowdOf(yam, this.drops.length + 40);
    this.group.add(stand, this.yams.group, troupe.group, this.notices.group);
    this.dome = this.moving(dome, BUTTON.x, BUTTON.y, BUTTON.z);
    this.lunch = this.moving(lunch, LUNCH.x, LUNCH.y, LUNCH.z);
    this.moving(plank, SHELF.x, SHELF.y, SHELF.z);
    const mesh = plank.children[0] as THREE.Mesh;
    this.plank = { mesh, straight: Float32Array.from(mesh.geometry.getAttribute("position").array) };
    this.last = { from: new THREE.Vector3(SUMMIT.x, 3, SUMMIT.z), to: new THREE.Vector3(SUMMIT.x, SUMMIT.y + 0.137 * SUMMIT.size + 0.13, SUMMIT.z), turn: { tilt: 0, turn: 0.2, lean: 0.12 }, leaves: 0, seconds: LANDS_LAST - WHEN.last, hop: 0, size: 1.7, color: SKINS[0]! };
    this.grips.push({ id: "free-yams", on: this.group, object: this.dome, radius: 0.19, enabled: false, verb: "press", onPress: () => this.press() });
    this.arrange();
  }
  private press(): void {
    this.goes++;
    this.pressed = 0;
    this.sounds.tock();
    this.sounds.bell(0.7);
    if (this.goes === 2) this.since = 0;
  }
  /** The wagon is here. The yams need to know, to leave it some room. */
  standBefore(z: number): void {
    this.frame = besideTheWagon(this.group, z);
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= WHEN.over;
  }
  get isPouring(): boolean {
    return this.since !== null && this.since >= POURS.from + 0.5;
  }
  /** Metres that the blanket is above where it belongs. Less than nothing: it lies on the yams. */
  get lifted(): number {
    if (this.since === null) return 0;
    const up = BULGE * smoothstep(WHEN.bulges, WHEN.bulged, this.since);
    const t = clamp((this.since - WHEN.settles) / (WHEN.settled - WHEN.settles), 0, 1);
    return up - (BULGE + SINKS) * t * t;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.pressed += dt;
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.grips[0]!.enabled = this.isOpen && this.since === null;
    this.hear((moment) => before !== null && before < moment && this.since! >= moment);
    this.arrange();
  }
  private hear(at: (moment: number) => boolean): void {
    const { sounds } = this;
    for (const [i, one] of PRICES.entries()) if (one.at > 0 && at(one.at)) i < PRICES.length - 1 ? sounds.tock(i) : sounds.bell(1);
    if (at(0.75)) sounds.rattle(8, 0.5, "wood");
    if (at(1.2)) sounds.rattle(16, 0.6, "wood");
    if (at(1.7)) sounds.rattle(24, 0.8, "wood");
    if (at(1)) sounds.creak(0.9);
    if (at(WHEN.bulges)) sounds.creak(0.6);
    if (at(WHEN.settled)) sounds.impact(9, 3, "felt");
    if (at(LANDS_LAST)) sounds.impact(1.2, 4, "wood", 0.3);
  }
  private get price(): Notice {
    if (this.since === null) return PRICES[this.goes]!.says;
    return PRICES.findLast(({ at }) => this.since! >= at)!.says;
  }
  /** 0 to 1. It bends from the first yam on. */
  private get load(): number {
    if (this.since === null) return this.goes * 0.12;
    return 0.12 + 0.88 * smoothstep(0.7, 1.9, this.since);
  }

  private arrange(): void {
    const { yams, troupe, notices, since } = this;
    for (const crowd of [yams, troupe, notices]) crowd.begin();
    notices.show(SIGN, posed(this.matrix, 0, 2.02, -0.32));
    // It is a proud little sign, and jumps every time.
    const flipped = since === null ? this.pressed : since - PRICES.findLast(({ at }) => since >= at)!.at;
    const jumps = this.isStill ? 0 : Math.exp(-flipped * 9) * 0.16;
    this.carryLunch();
    notices.show(this.price, this.lunch.matrix.clone().multiply(posed(this.matrix, 0, -0.17, 0.17, { size: LUNCH.price * (1 + jumps) })));
    const isDown = this.grips[0]!.enabled ? 0 : 1;
    if (this.pressed < 0.5 || since !== null) this.dome.position.y = BUTTON.y - BUTTON.dips * Math.exp(-this.pressed * 7);
    else this.dome.position.y = BUTTON.y - isDown * 0.012;
    this.bend(this.load);
    this.drawOwners();
    this.drawShelf();
    if (since !== null) {
      pour(yams, this.drops, since, this.frame, this.isStill);
      pour(yams, [this.last], since - WHEN.last, this.frame, this.isStill);
    }
    for (const crowd of [yams, troupe, notices]) crowd.end();
  }
  /** However many yams there are, there is one sandwich, and it is always on top. */
  private carryLunch(): void {
    const { lunch } = this;
    const t = this.since === null ? 0 : smoothstep(WHEN.carries, WHEN.carried, this.since);
    lunch.position.set(LUNCH.x, LUNCH.y, LUNCH.z);
    lunch.quaternion.identity();
    lunch.scale.setScalar(1 + (SUMMIT.size - 1) * t);
    if (t > 0) {
      lunch.position.lerp(summit.set(SUMMIT.x, SUMMIT.y, SUMMIT.z).applyMatrix4(this.frame), t).y += Math.sin(t * Math.PI) * 0.25;
      lunch.quaternion.slerp(facing.setFromRotationMatrix(this.frame), t);
    }
    lunch.updateMatrix();
  }
  /** How many yams there are for each of them, and how far the newest has come. */
  private hasComeBy(i: number): number {
    return this.goes === 0 ? 0 : this.since !== null ? 1 : clamp((this.pressed - 0.1 - i * 0.12) / 0.3, 0, 1);
  }
  private drawOwners(): void {
    const { troupe, yams, since } = this;
    for (const [i, { x, color }] of OWNERS.entries()) {
      const came = this.hasComeBy(i);
      const hops = this.isStill || this.goes === 0 || since !== null ? 0 : Math.abs(Math.sin(clamp(this.pressed - 0.5 - i * 0.1, 0, 1.2) * Math.PI * 2.5)) * 0.07;
      const sways = this.isStill ? 0 : Math.sin(this.time * 1.5 + i * 2.1) * 0.05;
      const root = posed(new THREE.Matrix4(), x, OWNER.y + hops, OWNER.z, { lean: sways, size: OWNER.size });
      troupe.add("body", root, this.color.set(color));
      const head = root.multiply(posed(this.matrix, 0, 0.68, 0, { turn: Math.sin(this.time * 0.8 + i) * 0.25 }));
      troupe.add("head", head, this.color.set(WOODS[i + 1]!));
      const on = head.multiply(posed(this.matrix, 0, 0.4, 0, { size: YAM / OWNER.size }));
      yams.add(on.clone(), SKINS[i]);
      if (came > 0) yams.add(on.multiply(posed(this.matrix, 0, 0.12 + (1 - came * came) * 1.1, 0, { lean: 0.12, turn: 0.35, size: Math.min(1, came * 3) })), SKINS[i + 1]);
    }
  }
  private drawShelf(): void {
    const { since } = this;
    const many = since === null ? 2 + this.goes * 2 : 4 + Math.floor(smoothstep(0.5, 1.7, since) * 16);
    for (let i = 0; i < many; i++) {
      const x = ((i % 5) - 2) * 0.155 + (Math.floor(i / 5) % 2) * 0.07;
      const y = 0.075 + Math.floor(i / 5) * 0.11 - this.sagAt(x);
      this.yams.add(posed(this.matrix, SHELF.x + x, SHELF.y + y, SHELF.z + (i % 2) * 0.05, { turn: 1.2 + (i % 3) * 0.25, lean: 0.1, size: 0.86 }), SKINS[i % SKINS.length]);
    }
  }
  private sagAt(x: number): number {
    return Math.max(0, this.load) * SHELF.bends * (1 - Math.min(1, (x / (SHELF.width / 2)) ** 2));
  }
  /** The plank itself. It is only worked out again when there is more on it. */
  private bend(load: number): void {
    if (load === this.sags) return;
    this.sags = load;
    const { mesh, straight } = this.plank;
    const position = mesh.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setY(i, straight[i * 3 + 1]! - this.sagAt(straight[i * 3]!));
    position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }
  override dispose(): void {
    for (const each of [this.yams, this.troupe, this.notices]) each.dispose();
    super.dispose();
  }
}

const summit = new THREE.Vector3();
const facing = new THREE.Quaternion();

async function standShape(): Promise<THREE.Group> {
  const bench = new Workbench("a million yams each");
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.016, 0.016, 2.1, 10), side * 0.54, 1.05, -0.35));
  // What the button is on.
  bench.add("paint", put(lathed(0.15, 0.2, BUTTON.y - 0.09, 20, 0.02), BUTTON.x, (BUTTON.y - 0.09) / 2, BUTTON.z), PAINT.cream, 0.5).add("paint", put(lathed(0.215, 0.215, 0.05, 24, 0.012), BUTTON.x, BUTTON.y - 0.065, BUTTON.z), PAINT.yellow, 0.4);
  for (const y of [0.25, 0.52, 0.79]) bench.add("paint", put(lathed(0.2 - y * 0.05, 0.206 - y * 0.05, 0.08, 20, 0.01), BUTTON.x, y, BUTTON.z), PAINT.red, 0.4);
  bench.add("paint", put(board(1.14, 0.05, 0.36, 0.014), OWNERS[1].x, OWNER.y - 0.025, OWNER.z), PAINT.cream, 0.5);
  for (let i = 0; i < 6; i++) bench.add("paint", put(board(0.18, OWNER.y - 0.05, 0.03, 0.008), OWNERS[1].x + (i - 2.5) * 0.184, (OWNER.y - 0.05) / 2, OWNER.z + 0.15), i % 2 ? PAINT.cream : PAINT.green, 0.5);
  // For lunch.
  bench.add("paint", put(lathed(0.05, 0.13, LUNCH.y - 0.05, 16, 0.02), LUNCH.x, (LUNCH.y - 0.05) / 2, LUNCH.z), PAINT.navy, 0.4).add("gold", put(lathed(0.1, 0.08, 0.02, 26), LUNCH.x, LUNCH.y - 0.055, LUNCH.z), "#d8a848");
  for (const side of [-1, 1]) bench.add("wood", put(board(0.03, 0.05, SHELF.deep, 0.006), SHELF.x + side * (SHELF.width / 2 - 0.02), SHELF.y - 0.035, SHELF.z)).add("wood", put(lathed(0.014, 0.014, SHELF.y - 0.05, 8), SHELF.x + side * (SHELF.width / 2 - 0.02), (SHELF.y - 0.05) / 2, SHELF.z));
  const stand = await bench.glue();
  markMoving(stand);
  return stand;
}
/** One sandwich, on something fit for a king. Its plate is just under y = 0. */
async function lunchShape(): Promise<THREE.Group> {
  const bench = new Workbench("the only sandwich").add("gold", put(lathed(0.2, 0.17, 0.03, 26), 0, -0.035, 0), "#d8a848");
  // Whatever is between the bread sticks out, or nobody would know what it is.
  for (const [y, high, wide, stuff, color] of [[0.005, 0.05, 0.3, "felt", "#f1d9a2"], [0.036, 0.016, 0.36, "paint", "#7fae4a"], [0.057, 0.026, 0.32, "paint", "#e0533d"], [0.077, 0.014, 0.35, "paint", "#f4c43c"], [0.11, 0.054, 0.3, "felt", "#f1d9a2"]] as const) bench.add(stuff, put(board(wide, high, wide * 0.8, Math.min(high * 0.45, 0.02)), 0, y, 0, { turn: 0.3 }), color, 0);
  return bench.glue();
}
const domeShape = (): Promise<THREE.Group> => new Workbench("free yams").add("gloss", plain(new THREE.SphereGeometry(0.17, 30, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.62, 1)), "#d8301f").add("gloss", put(lathed(0.17, 0.17, 0.05, 30, 0.004), 0, -0.024, 0), "#d8301f").glue();
/** In enough pieces to bend. */
const plankShape = (): Promise<THREE.Group> => new Workbench("bending shelf").add("wood", plain(new THREE.BoxGeometry(SHELF.width, 0.024, SHELF.deep, 18, 1, 1))).glue();
/** Its long side is x, and it faces +z. White wherever it takes a colour, and small enough to draw hundreds of. */
function yamShape(): Promise<THREE.Group> {
  const [across, long] = [0.08, 0.29];
  const body = new THREE.SphereGeometry(1, 14, 9);
  const position = body.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const along = position.getX(i);
    const thick = across * (1 - 0.22 * along - 0.12 * along ** 4);
    position.setXYZ(i, (along * long) / 2, position.getY(i) * thick + 0.012 * along ** 2, position.getZ(i) * thick);
  }
  body.computeVertexNormals();
  const bench = new Workbench("one of a million yams").add("paint", plain(body), "#ef8f4c", 0);
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.009, 7, 5).scale(1, 1.25, 0.6)), -0.02 + side * 0.024, 0.012, across * 0.985), "#1b1210");
  return bench.add("gloss", cord([[-0.034, -0.012, across * 0.985], [-0.02, -0.015, across], [-0.006, -0.012, across * 0.985]], 0.0034, 4), "#6b2716").glue();
}
