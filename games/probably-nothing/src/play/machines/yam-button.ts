import * as THREE from "three";
import { paced } from "../../collapse/smash/pace.ts";
import { ONE_MORE, SMASHES } from "../../collapse/smash/smashes.ts";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { HEAD_TALL, NECK, posed, Troupe, WOODS } from "../../life/bodies.ts";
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
const WHEN = { carries: 1.35, carried: 2.45 } as const;
/** What a sandwich costs, and from when. The first two are for before and after the first go. */
const PRICES = [
  { says: price("1 YAM"), at: 0 },
  { says: price("2 YAMS"), at: 0 },
  { says: price("4 YAMS"), at: 0.12 },
  { says: price("8 YAMS"), at: 0.52 },
  { says: price("64 YAMS"), at: 0.88 },
  { says: price("4,096 YAMS"), at: 1.2 },
  { says: price("A MILLION YAMS"), at: 1.5 },
  { says: price("A MILLION AND 1"), at: ONE_MORE.tag },
] as const;
/** Metres in front of the wagon at which the hill begins. */
const HILL = { from: 1.75, rows: 17, deep: 0.31, across: 0.4, up: 0.195, wide: 3, high: 2.05 };
const POURS = { from: 0.25, seconds: 1.75 };
const SKINS = ["#ffffff", "#f3d5c4", "#e2b9c4", "#ffe6b8"].map((color) => new THREE.Color(color));
/** What the hill does once there is one too many. It parts round the wagon, and what the sandwich stands on stays. */
const BURST = { far: [2.4, 9.5], high: [0.7, 2.3], spreads: 19, beside: 1.75, stays: 0.95, sinks: 0.62, price: 0.8 } as const;
const SHADE = new THREE.Color("#a87a68");

/** One of the hill, and where it ends up. Null: it stays. */
interface Heaped extends Drop {
  lands: THREE.Vector3 | null;
  high: number;
  spins: number;
}
/** They come out of nowhere, just under the blanket. The lowest first, and twice as many of them every time. */
function hillOfYams(): Heaped[] {
  const random = new Random("a million yams each");
  const places: Omit<Drop, "leaves">[] = [];
  for (let row = 0; row < HILL.rows; row++) {
    for (let x = -HILL.wide + (row % 2) * 0.2; x <= HILL.wide; x += HILL.across) {
      const top = Math.min(HILL.high, 0.1 + row * HILL.up + 0.35 * Math.exp(-((x / 1.6) ** 2)) * (row / HILL.rows));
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
    const to = new THREE.Vector3(0, Math.min(HILL.high - 0.3, row * HILL.up - 0.22), -(HILL.from + row * HILL.deep) - 0.3);
    const isCovered = leaves(places.findIndex((place) => place.to.y >= to.y)) + 0.45;
    for (let x = -HILL.wide; x <= HILL.wide; x += 0.85) drops.push({ from: to.clone().setX(x).setY(to.y - 1.4), to: to.clone().setX(x), turn: { tilt: 0, turn: x, lean: x * 7 }, leaves: isCovered, seconds: 0.35, hop: 0, size: 4.4, color: SHADE });
  }
  return drops.map((drop): Heaped => {
    const { x, y, z } = drop.to;
    const [beside, ahead] = [x - SUMMIT.x, SUMMIT.z - z];
    // Nothing in front of the price stays higher than it hangs.
    const top = SUMMIT.y - BURST.sinks - (ahead < 0.1 ? BURST.price : 0);
    if (Math.hypot(beside, ahead) < BURST.stays && y < top) return { ...drop, lands: null, high: 0, spins: 0 };
    const angle = Math.atan2(ahead, beside) + random.range(-0.25, 0.25);
    const far = random.range(...BURST.far);
    const lands = new THREE.Vector3(SUMMIT.x + Math.cos(angle) * far, 0.14, SUMMIT.z - Math.sin(angle) * far * 1.3);
    // Nobody is hit.
    if (lands.z > -3.4 && Math.abs(lands.x) < BURST.beside) lands.x = (beside < 0 ? -1 : 1) * random.range(BURST.beside, BURST.beside + 2);
    lands.z = Math.min(lands.z, -0.3);
    return { ...drop, lands, high: random.range(...BURST.high), spins: random.pick([-2, -1, 1, 2]) };
  });
}

/** A button that gives everybody more yams, and the one sandwich that they would all like to buy with them. */
export class YamButton extends Machine {
  goes = 0;
  since: number | null = null;
  isOpen = false;
  momentAt = (since: number): number => since;
  /** Everything but the hill and what is on it. It falls over with the rest. */
  private readonly stall = new THREE.Group();
  private readonly yams: Crowd;
  private readonly troupe: Troupe;
  private readonly notices = new Notices([SIGN, ...PRICES.map(({ says }) => says)]);
  private readonly dome: THREE.Group;
  private readonly lunch: THREE.Group;
  private readonly plank: { mesh: THREE.Mesh; straight: Float32Array };
  private readonly isStill: boolean;
  private readonly drops = hillOfYams();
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
    this.stall.add(stand, troupe.group);
    this.group.add(this.stall, this.yams.group, this.notices.group);
    this.dome = this.moving(dome, BUTTON.x, BUTTON.y, BUTTON.z);
    this.lunch = this.moving(lunch, LUNCH.x, LUNCH.y, LUNCH.z);
    this.moving(plank, SHELF.x, SHELF.y, SHELF.z);
    this.stall.add(this.dome, plank);
    const mesh = plank.children[0] as THREE.Mesh;
    this.plank = { mesh, straight: Float32Array.from(mesh.geometry.getAttribute("position").array) };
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
  /** The sandwich, in line space. */
  get lunchAt(): THREE.Vector3 {
    this.group.updateMatrixWorld();
    return this.lunch.getWorldPosition(new THREE.Vector3());
  }
  get isPouring(): boolean {
    return this.since !== null && this.since >= POURS.from + 0.5;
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
    for (const [i, one] of PRICES.entries()) if (one.at > 0 && one.at < ONE_MORE.tag && at(one.at)) sounds.tock(i);
    if (at(0.75)) sounds.rattle(8, 0.5, "wood");
    if (at(1.2)) sounds.rattle(16, 0.6, "wood");
    if (at(1.7)) sounds.rattle(24, 0.8, "wood");
    if (at(1)) sounds.creak(0.9);
  }
  private get price(): Notice {
    if (this.since === null) return PRICES[this.goes]!.says;
    return PRICES.findLast(({ at }) => this.momentAt(this.since!) >= at)!.says;
  }
  /** 0 to 1. It bends from the first yam on. */
  private get load(): number {
    if (this.since === null) return this.goes * 0.12;
    return 0.12 + 0.88 * smoothstep(0.7, 1.9, this.since);
  }

  private arrange(): void {
    const { yams, troupe, notices, since } = this;
    for (const crowd of [yams, troupe, notices]) crowd.begin();
    // It is a proud little sign, and jumps every time.
    const moment = since === null ? 0 : this.momentAt(since);
    const flipped = since === null ? this.pressed : moment - PRICES.findLast(({ at }) => moment >= at)!.at;
    const jumps = this.isStill ? 0 : Math.exp(-flipped * 9) * 0.16;
    this.fallOver(moment);
    notices.show(SIGN, this.stall.matrix.clone().multiply(posed(this.matrix, 0, 2.02, -0.32)));
    this.carryLunch(moment);
    notices.show(this.price, this.lunch.matrix.clone().multiply(posed(this.matrix, 0, -0.17, 0.17, { size: LUNCH.price * (1 + jumps) })));
    const isDown = this.grips[0]!.enabled ? 0 : 1;
    if (this.pressed < 0.5 || since !== null) this.dome.position.y = BUTTON.y - BUTTON.dips * Math.exp(-this.pressed * 7);
    else this.dome.position.y = BUTTON.y - isDown * 0.012;
    this.bend(this.load);
    this.drawOwners();
    this.drawShelf();
    if (since !== null) {
      if (moment < ONE_MORE.lands) pour(yams, this.drops, since, this.frame, this.isStill);
      else for (const yam of this.drops) this.burst(yam, moment);
    }
    for (const crowd of [yams, troupe, notices]) crowd.end();
  }
  /** For a moment it shakes, and then it is everywhere else. */
  private burst({ to, turn, lands, high, spins, size, color }: Heaped, moment: number): void {
    const age = paced(moment, HITS) - paced(ONE_MORE.bursts + to.distanceTo(summit.set(SUMMIT.x, SUMMIT.y, SUMMIT.z)) / BURST.spreads, HITS);
    const shakes = this.isStill ? 0 : smoothstep(ONE_MORE.bursts - 0.4, ONE_MORE.bursts, moment) * (age < 0 ? 1 : 0) * Math.sin(moment * 38 + to.x * 9) * 0.02;
    at.copy(to).y += shakes;
    let t = 0;
    if (lands && age > 0) {
      const up = Math.sqrt((2 * high) / GRAVITY);
      const seconds = up + Math.sqrt((2 * Math.max(0.1, to.y + high - lands.y)) / GRAVITY);
      t = Math.min(1, age / seconds);
      const flown = Math.min(age, seconds);
      at.lerpVectors(to, lands, t).y = Math.max(lands.y, to.y + GRAVITY * up * flown - (GRAVITY / 2) * flown * flown);
      // One small hop, and it lies there.
      at.y += 0.18 * Math.sin(clamp((age - seconds) / 0.28, 0, 1) * Math.PI);
    }
    // The large dark ones were only there to fill the hill.
    if (color === SHADE && t > 0) return;
    this.yams.add(this.matrix.multiplyMatrices(this.frame, posed(new THREE.Matrix4(), at.x, at.y, at.z, { tilt: turn.tilt * (1 - t) + spins * t * Math.PI * 2, lean: turn.lean * (1 - t), turn: turn.turn, size })), color);
  }
  private fallOver(moment: number): void {
    const t = clamp((paced(moment, HITS) - ONE_MORE.bursts - 0.1) / 0.7, 0, 1);
    this.stall.rotation.x = -(Math.PI / 2 - 0.06) * t ** 2.4;
    this.stall.updateMatrix();
  }
  /** However many yams there are, there is one sandwich, and it is always on top. */
  private carryLunch(moment: number): void {
    const { lunch } = this;
    const t = this.since === null ? 0 : smoothstep(WHEN.carries, WHEN.carried, this.since);
    lunch.position.set(LUNCH.x, LUNCH.y, LUNCH.z);
    lunch.quaternion.identity();
    lunch.scale.setScalar(1 + (SUMMIT.size - 1) * t);
    if (t > 0) {
      lunch.position.lerp(summit.set(SUMMIT.x, SUMMIT.y - BURST.sinks * smoothstep(ONE_MORE.bursts + 0.35, ONE_MORE.bursts + 1.1, moment), SUMMIT.z).applyMatrix4(this.frame), t).y += Math.sin(t * Math.PI) * 0.25;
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
      const head = root.multiply(posed(this.matrix, 0, NECK, 0, { turn: Math.sin(this.time * 0.8 + i) * 0.25 }));
      troupe.add("head", head, this.color.set(WOODS[i + 1]!));
      const on = this.stall.matrix.clone().multiply(head).multiply(posed(this.matrix, 0, HEAD_TALL + 0.045, 0, { size: YAM / OWNER.size }));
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
      this.yams.add(posed(shelved, SHELF.x + x, SHELF.y + y, SHELF.z + (i % 2) * 0.05, { turn: 1.2 + (i % 3) * 0.25, lean: 0.1, size: 0.86 }).premultiply(this.stall.matrix), SKINS[i % SKINS.length]);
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

const GRAVITY = 9.82;
const shelved = new THREE.Matrix4();
const HITS = SMASHES.yams!.hits;
const at = new THREE.Vector3();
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
export function yamShape(skin = "#ef8f4c"): Promise<THREE.Group> {
  const [across, long] = [0.08, 0.29];
  const body = new THREE.SphereGeometry(1, 14, 9);
  const position = body.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const along = position.getX(i);
    const thick = across * (1 - 0.22 * along - 0.12 * along ** 4);
    position.setXYZ(i, (along * long) / 2, position.getY(i) * thick + 0.012 * along ** 2, position.getZ(i) * thick);
  }
  body.computeVertexNormals();
  const bench = new Workbench("one of a million yams").add("paint", plain(body), skin, 0);
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.009, 7, 5).scale(1, 1.25, 0.6)), -0.02 + side * 0.024, 0.012, across * 0.985), "#1b1210");
  return bench.add("gloss", cord([[-0.034, -0.012, across * 0.985], [-0.02, -0.015, across], [-0.006, -0.012, across * 0.985]], 0.0034, 4), "#6b2716").glue();
}
