import * as THREE from "three";
import { approach, clamp, lerp, smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { board, cord, cutOut, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Hamster } from "./hamster.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const WHEEL = { radius: 0.29, deep: 0.22, y: 0.335, z: 0.02, rungs: 18 };
/** On either side of the plug. */
const WHEELS_AT = [-0.64, 0.64] as const;
const HAMSTER = 1.75;
const PANEL = { width: 0.54, height: 0.72, z: -0.09, middle: 0.4, hole: 0.215 };
const DECK = { y: 0.765, z: -0.1, half: 0.98 };
/** The plug in its socket, and pulled all the way: down, and towards whoever pulls. */
const PLUG = { in: new THREE.Vector3(0, PANEL.middle, PANEL.z + 0.035), out: new THREE.Vector3(0, 0.13, PANEL.z + 0.4) };
/** Where it ends up, on its side. */
const DROPPED = { at: new THREE.Vector3(0.05, 0.105, 0.13), turn: turned(0.12, 0.9, 0.25) };
/** Seconds from the pull until there is light again. */
export const LAMPS_BACK_AFTER = 4.1;
/** What happens after the pull, in seconds. */
const WHEN = { hits: 0.32, sleeps: 0.8, nextSleeps: 0.55, turns: 2.1, pays: 2.95, nextPays: 0.38, power: LAMPS_BACK_AFTER, over: 5.3 };
const COINS = 3;
const TURNING = 0.7;
const FULL_SPIN = 7.5;
const TRAIN = { speed: 0.42, gap: 0.5, cars: 3, between: 0.185, scale: 1.3 };
const BULBS = 12;
const WARM = new THREE.Color("#ffb65a");

const flat = { tilt: Math.PI / 2 };

/** The hamster is on the inside, and the near side is open. */
function wheel(i: number): Promise<THREE.Group> {
  const color = [PAINT.orange, PAINT.green][i]!;
  const bench = new Workbench(`hamster wheel ${i}`);
  const { radius, deep, rungs } = WHEEL;
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.TorusGeometry(radius, 0.013, 8, 40)), 0, 0, (side * deep) / 2), color);
  for (let k = 0; k < rungs; k++) bench.add("paint", put(board(0.05, 0.011, deep, 0.004), 0, radius, 0).rotateZ((k / rungs) * Math.PI * 2), k % 2 ? PAINT.cream : color, 0.5);
  for (let k = 0; k < 3; k++) bench.add("paint", put(board(radius * 2, 0.022, 0.012, 0.004), 0, 0, -deep / 2 - 0.004, { lean: (k / 3) * Math.PI }), color, 0.5);
  return bench.add("paint", put(lathed(0.03, 0.03, 0.03, 20), 0, 0, -deep / 2 - 0.012, flat), PAINT.navy, 0.4).glue();
}
async function frame(): Promise<THREE.Group> {
  const bench = new Workbench("hamster engine");
  const { half, y, z } = DECK;
  for (const x of WHEELS_AT) {
    bench.add("paint", put(board(0.05, WHEEL.y + 0.06, 0.03, 0.008), x, (WHEEL.y + 0.06) / 2, WHEEL.z - WHEEL.deep / 2 - 0.045), PAINT.navy, 0.6);
    bench.add("paint", put(board(0.24, 0.03, 0.2, 0.01), x, 0.015, WHEEL.z - 0.02), PAINT.navy, 0.6);
  }
  const panel = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector2((a! * PANEL.width) / 2, (b! * PANEL.height) / 2)));
  panel.holes.push(new THREE.Path().absarc(0, PANEL.middle - PANEL.height / 2, PANEL.hole + 0.008, 0, Math.PI * 2, true) as THREE.Path);
  bench.add("paint", put(cutOut(panel, 0.05, 0.008), 0, PANEL.height / 2, PANEL.z - 0.03), PAINT.teal);
  bench.add("paint", put(plain(new THREE.TorusGeometry(PANEL.hole + 0.014, 0.014, 10, 48)), 0, PANEL.middle, PANEL.z + 0.022), PAINT.cream);
  // The dark behind it.
  bench.add("matt", put(board(PANEL.width - 0.04, PANEL.height - 0.1, 0.012, 0.002), 0, PANEL.middle, PANEL.z - 0.2), "#1c1a2c");
  for (const side of [-1, 1]) bench.add("paint", put(board(0.03, PANEL.height, 0.2, 0.008), side * (PANEL.width / 2 - 0.015), PANEL.height / 2, PANEL.z - 0.11), PAINT.teal, 0.6);
  // A line along the top, with a tunnel at either end.
  bench.add("paint", put(board(half * 2 + 0.2, 0.045, 0.17, 0.01), 0, y - 0.024, z), PAINT.navy, 0.6);
  for (const at of [-0.04, 0.04]) bench.add("wood", put(board(half * 2 + 0.1, 0.012, 0.012, 0.003), 0, y + 0.004, z + at));
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.24, 0.22, 0.03, 0.01), side * half, y + 0.11, z + 0.085), PAINT.red, 0.6).add("paint", put(board(0.24, 0.22, 0.03, 0.01), side * half, y + 0.11, z - 0.085), PAINT.red, 0.6);
    bench.add("paint", put(board(0.3, 0.04, 0.24, 0.012), side * half, y + 0.235, z), PAINT.cream, 0.8).add("paint", put(board(0.045, y - 0.02, 0.1, 0.01), side * (half + 0.07), (y - 0.02) / 2, z - 0.01), PAINT.red, 0.6);
  }
  return bench.glue();
}
/** Made this big, and then scaled to its hole. */
const TURNTABLE = 0.185;
/** One side is a socket, and behind it, all this time, there is a pig. */
async function turntable(): Promise<THREE.Group> {
  const hole = TURNTABLE;
  const bench = new Workbench("turntable");
  bench.add("paint", put(lathed(hole, hole, 0.026, 44, 0.006), 0, 0, 0, flat), PAINT.cream, 0.5);
  bench.add("paint", put(plain(new THREE.TorusGeometry(0.115, 0.012, 10, 40)), 0, 0, 0.014), PAINT.navy);
  for (const side of [-1, 1]) bench.add("matt", put(lathed(0.018, 0.018, 0.006, 16, 0.001), side * 0.045, 0, 0.014, flat), "#17120f");
  // The pig looks the other way, so everything of it is at -z.
  const gold = "#f4b936";
  const pig = (radius: number, x: number, y: number, z: number, [wide, high, deep] = [1, 1, 1]) => put(plain(new THREE.SphereGeometry(radius, 24, 18).scale(wide!, high!, deep!)), x, y, -z);
  bench.add("gloss", pig(0.092, 0, -0.012, 0.075, [1.28, 1, 0.85]), gold).add("gloss", put(lathed(0.034, 0.038, 0.05, 22, 0.008), -0.052, -0.02, -0.158, { tilt: -Math.PI / 2 }), "#ffcf5e");
  for (const side of [-1, 1]) {
    bench.add("gloss", pig(0.0062, -0.052 + side * 0.012, -0.02, 0.185), "#7a4a12").add("gloss", pig(0.0105, -0.052 + side * 0.045, 0.022, 0.142), "#17120f");
    bench.add("gloss", put(plain(new THREE.ConeGeometry(0.025, 0.05, 14)), -0.052 + side * 0.052, 0.072, -0.1, { lean: -side * 0.45 }), "#ffcf5e");
    bench.add("gloss", put(lathed(0.021, 0.018, 0.04, 14, 0.004), side * 0.062, -0.1, -0.07), gold);
  }
  bench.add("gloss", put(plain(new THREE.TorusGeometry(0.02, 0.006, 8, 18, 4.6)), 0.122, 0.02, -0.07), gold);
  bench.add("matt", put(board(0.064, 0.012, 0.016, 0.003), 0.03, 0.079, -0.075), "#6b3f10");
  bench.add("paint", put(board(0.26, 0.022, 0.13, 0.006), 0, -0.128, -0.07), PAINT.red, 0.5);
  return bench.glue();
}
/** Its prongs point along -z. The ball at the end says how it wants to be held. */
function plug(): Promise<THREE.Group> {
  const bench = new Workbench("the big plug");
  for (const side of [-1, 1]) bench.add("gold", put(board(0.02, 0.034, 0.075, 0.004), side * 0.045, 0, 0), "#e2b04a");
  bench.add("paint", put(lathed(0.082, 0.1, 0.1, 30, 0.02), 0, 0, 0.09, flat), PAINT.navy, 0.5).add("paint", put(lathed(0.055, 0.075, 0.04, 26, 0.01), 0, 0, 0.158, flat), PAINT.navy, 0.5);
  bench.add("paint", put(lathed(0.04, 0.04, 0.02, 24), 0, 0, 0.186, flat), PAINT.cream, 0.4);
  return bench.add("paint", put(plain(new THREE.SphereGeometry(0.062, 26, 18)), 0, 0, 0.236), PAINT.red, 0.4).glue();
}
/** An engine with a wagon of lemons and one of blocks. The wheels stand on y = 0. */
function car(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`toy train ${i}`);
  for (const x of [-0.045, 0.045]) for (const side of [-1, 1]) bench.add("paint", put(lathed(0.021, 0.021, 0.014, 18, 0.003), x, 0.021, side * 0.036, flat), PAINT.cream, 0.3);
  if (i > 0) {
    bench.add("paint", put(board(0.155, 0.055, 0.076, 0.006), 0, 0.062, 0), i === 1 ? PAINT.blue : PAINT.green, 0.5).add("wood", put(board(0.05, 0.01, 0.014, 0.002), 0.09, 0.045, 0));
    for (const [k, x] of [-0.045, 0.005, 0.05].entries()) i === 1 ? bench.add("gloss", put(plain(new THREE.SphereGeometry(0.026, 14, 10).scale(1.2, 1, 1)), x, 0.1, (k % 2) * 0.02 - 0.01), PAINT.yellow) : bench.add("paint", put(board(0.042, 0.042, 0.042, 0.005), x, 0.108, 0, { turn: k * 0.4 }), [PAINT.red, PAINT.cream, PAINT.orange][k], 0.4);
    return bench.glue();
  }
  bench.add("paint", put(board(0.17, 0.024, 0.07, 0.005), 0, 0.042, 0), PAINT.navy, 0.4).add("paint", put(lathed(0.034, 0.034, 0.1, 24, 0.005), 0.032, 0.086, 0, { lean: Math.PI / 2 }), PAINT.red, 0.4);
  bench.add("paint", put(board(0.066, 0.1, 0.074, 0.006), -0.05, 0.1, 0), PAINT.red, 0.5).add("paint", put(board(0.086, 0.014, 0.092, 0.005), -0.05, 0.156, 0), PAINT.navy, 0.5);
  bench.add("paint", put(lathed(0.022, 0.013, 0.05, 18, 0.004), 0.055, 0.14, 0), PAINT.yellow, 0.4).add("gloss", put(plain(new THREE.SphereGeometry(0.013, 14, 10)), 0.088, 0.09, 0), "#fff3c4");
  return bench.glue();
}
const depositCoin = () => new Workbench("deposit").add("gloss", put(lathed(0.036, 0.036, 0.011, 24, 0.003), 0, 0, 0, flat), "#f4b936").add("gloss", put(plain(new THREE.TorusGeometry(0.024, 0.003, 6, 22)), 0, 0, 0.005), "#c98a1c").glue();

/** Wool from the wheels on one side to the plug, which it follows about. */
class Cable {
  readonly group: THREE.Group;
  private readonly side: -1 | 1;
  static async load(side: -1 | 1): Promise<Cable> {
    return new Cable(side, await new Workbench("cable").add("knit", Cable.shape(side, PLUG.in, 0), PAINT.yellow).glue());
  }
  private constructor(side: -1 | 1, group: THREE.Group) {
    this.side = side;
    this.group = group;
    markMoving(group);
    group.traverse((node) => (node.frustumCulled = false));
  }
  private static shape(side: -1 | 1, plug: THREE.Vector3, slack: number): THREE.BufferGeometry {
    const [x, y, z] = [side * WHEELS_AT[1], 0.045, WHEEL.z + 0.13];
    const tail = plug.clone().add(new THREE.Vector3(side * 0.075, -0.04, 0.09));
    return cord([[x + side * 0.3, y, z - 0.02], [x, y - 0.014, z + 0.05], [lerp(x, tail.x, 0.45), Math.max(0.03, lerp(y, tail.y, 0.12) - slack * 0.03), z + 0.09 + slack * 0.03], [lerp(x, tail.x, 0.82), lerp(y, tail.y, 0.55), lerp(z + 0.06, tail.z, 0.7)], tail.toArray()], 0.0165, 26);
  }
  follow(plug: THREE.Vector3, slack: number): void {
    const now = Cable.shape(this.side, plug, slack);
    const { geometry } = this.group.children[0] as THREE.Mesh;
    for (const name of ["position", "normal"]) (geometry.getAttribute(name) as THREE.BufferAttribute).copyArray(now.getAttribute(name).array).needsUpdate = true;
    now.dispose();
  }
}

interface Pieces {
  frame: THREE.Group;
  wheels: THREE.Group[];
  hamsters: Hamster[];
  turntable: THREE.Group;
  plug: THREE.Group;
  cables: Cable[];
  train: THREE.Group[];
  coins: THREE.Group[];
}

/** Two hamsters in two wheels, one plug, and a train that goes on whether or not it is in. */
export class HamsterEngine extends Machine {
  /** Seconds since the plug came out. Null: it is still in. */
  since: number | null = null;
  private readonly pieces: Pieces;
  private readonly spins = WHEELS_AT.map(() => FULL_SPIN);
  private readonly bulbs: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly lastPlug = new THREE.Vector3();
  private power = 1;
  private along = 0;
  private time = 0;
  private pulled = 0;
  private rocking = 0;
  private readonly isStill: boolean;

  static async load(sounds: MachineSounds, isStill: boolean): Promise<HamsterEngine> {
    const [body, table, big, wheels, hamsters, cables, train, coins] = await Promise.all([
      frame(), turntable(), plug(), Promise.all(WHEELS_AT.map((_, i) => wheel(i))), Promise.all(WHEELS_AT.map((_, i) => Hamster.load(i * 0.37))), Promise.all([Cable.load(-1), Cable.load(1)]),
      Promise.all(Array.from({ length: TRAIN.cars }, (_, i) => car(i))), Promise.all(Array.from({ length: COINS }, depositCoin)),
    ]);
    return new HamsterEngine(sounds, isStill, { frame: body, turntable: table, plug: big, wheels, hamsters, cables, train, coins });
  }
  private constructor(sounds: MachineSounds, isStill: boolean, pieces: Pieces) {
    super(sounds);
    this.pieces = pieces;
    this.isStill = isStill;
    this.group.add(pieces.frame);
    for (const [i, x] of WHEELS_AT.entries()) {
      this.moving(pieces.wheels[i]!, x, WHEEL.y, WHEEL.z);
      const { object } = pieces.hamsters[i]!;
      this.moving(object, x, WHEEL.y - WHEEL.radius + 0.008, WHEEL.z + 0.01);
      // They run towards the plug.
      object.scale.set(x > 0 ? -HAMSTER : HAMSTER, HAMSTER, HAMSTER);
    }
    this.moving(pieces.turntable, 0, PANEL.middle, PANEL.z).scale.setScalar(PANEL.hole / TURNTABLE);
    this.moving(pieces.plug, ...PLUG.in.toArray()).scale.setScalar(1.15);
    for (const { group } of pieces.cables) this.group.add(group);
    for (const wagon of pieces.train) this.moving(wagon, 0, DECK.y + 0.01, DECK.z).scale.setScalar(TRAIN.scale);
    for (const coin of pieces.coins) this.moving(coin).visible = false;
    this.bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.014, 14, 10), new THREE.MeshBasicMaterial(), BULBS);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < BULBS; i++) this.bulbs.setMatrixAt(i, matrix.makeTranslation(((i + 0.5) / BULBS - 0.5) * DECK.half * 1.8, DECK.y - 0.024, DECK.z + 0.088));
    this.bulbs.frustumCulled = false;
    this.group.add(this.bulbs);
    this.grips.push({
      id: "plug", on: this.group, object: pieces.plug, radius: 0.13, enabled: false, verb: "pull", springsBack: false,
      path: (t) => PLUG.in.clone().lerp(PLUG.out, t),
      onMove: (t) => (this.pulled = t),
      onDone: () => this.comeOut(),
    });
    this.runTrain(0);
  }

  open(): void {
    this.grips[0]!.enabled = this.since === null;
  }
  private comeOut(): void {
    this.since = 0;
    this.pulled = 0;
    this.rocking = 1;
    this.sounds.impact(2.4, 5, "box");
    this.sounds.pop(0.6);
    this.send(this.pieces.plug, DROPPED.at, { seconds: WHEN.hits, hop: 0.06, turn: DROPPED.turn, then: () => this.sounds.thump() });
  }
  /** All of it done, without a sound. */
  finish(): void {
    const { plug: big, hamsters, turntable: table, coins } = this.pieces;
    this.since = WHEN.over;
    this.grips[0]!.enabled = false;
    big.position.copy(DROPPED.at);
    big.quaternion.copy(DROPPED.turn);
    this.spins.fill(0);
    for (const hamster of hamsters) hamster.sleep();
    for (const coin of coins) coin.visible = false;
    table.rotation.y = Math.PI;
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= WHEN.over;
  }
  /** The deposits are in, and the lamps may come back. */
  get isPaid(): boolean {
    return this.since !== null && this.since >= WHEN.power;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    const before = this.since;
    if (this.since !== null) this.since += dt;
    const at = (moment: number) => before !== null && before < moment && this.since! >= moment;
    this.spin(dt);
    this.runTrain(dt);
    this.pay(at);
    this.lean(dt);
    this.shine(dt);
    const { plug: big, cables } = this.pieces;
    if (big.position.distanceToSquared(this.lastPlug) < 1e-8) return;
    this.lastPlug.copy(big.position);
    for (const cable of cables) cable.follow(big.position, this.since === null ? 0 : clamp(this.since / 0.4, 0, 1));
  }
  /** One after another they run out, ride up a little way, and lie down where they are. */
  private spin(dt: number): void {
    const { wheels, hamsters } = this.pieces;
    for (const [i, hamster] of hamsters.entries()) {
      const x = WHEELS_AT[i]!;
      const way = x > 0 ? 1 : -1;
      const stopsAt = WHEN.sleeps + i * WHEN.nextSleeps;
      const slowing = this.since === null ? 1 : 1 - smoothstep(0, stopsAt, this.since);
      this.spins[i] = FULL_SPIN * slowing;
      wheels[i]!.rotation.z += way * this.spins[i]! * dt;
      hamster.pace = Math.max(0.35, slowing);
      if (this.since !== null && this.since >= stopsAt && !hamster.isAsleep) {
        hamster.sleep();
        this.sounds.impact(0.1, 1.6, "felt", clamp(x, -0.6, 0.6));
      }
      hamster.update(dt);
      // The wheel rocks once with the weight of him.
      const rocks = this.since === null || this.since < stopsAt ? 0 : Math.sin((this.since - stopsAt) * 5) * Math.exp(-(this.since - stopsAt) * 2.4) * 0.22;
      const angle = way * rocks;
      if (hamster.isAsleep) wheels[i]!.rotation.z += way * rocks * dt * 3;
      hamster.object.position.set(x + Math.sin(angle) * (WHEEL.radius - 0.008), WHEEL.y - Math.cos(angle) * (WHEEL.radius - 0.008), WHEEL.z + 0.01);
      hamster.object.rotation.z = angle;
    }
  }
  /** It never stops, whatever happens under it. */
  private runTrain(dt: number): void {
    const { half } = DECK;
    const length = half * 2 + TRAIN.gap;
    this.along = (this.along + dt * TRAIN.speed) % length;
    for (const [i, wagon] of this.pieces.train.entries()) {
      const x = ((this.along - i * TRAIN.between * TRAIN.scale + length) % length) - half;
      wagon.position.set(x, DECK.y + 0.01 + (this.isStill ? 0 : Math.abs(Math.sin(this.time * 13 + i)) * 0.002), DECK.z);
      wagon.visible = x < half;
    }
  }
  private pay(at: (moment: number) => boolean): void {
    if (this.since === null) return;
    const { turntable: table, coins } = this.pieces;
    if (at(WHEN.turns)) this.sounds.creak(0.7);
    const turn = clamp((this.since - WHEN.turns) / TURNING, 0, 1);
    // A little too far, and back.
    table.rotation.y = Math.PI * (smoothstep(0, 1, turn) + Math.sin(turn * Math.PI) * 0.06);
    if (at(WHEN.turns + TURNING)) this.sounds.tock(0);
    for (const [i, coin] of coins.entries()) {
      if (!at(WHEN.pays + i * WHEN.nextPays)) continue;
      const side = i % 2 ? 1 : -1;
      coin.visible = true;
      coin.position.set(side * 0.5, 0.62, 0.26);
      coin.rotation.set(0, side * 0.8, 0);
      this.send(coin, SLOT, {
        seconds: 0.42, hop: 0.16,
        then: () => {
          coin.visible = false;
          this.sounds.tock(i + 1);
        },
      });
    }
    if (at(WHEN.power)) this.sounds.bell(0.5);
  }
  /** Everything gives a little towards whoever pulls, and rocks back when the plug lets go. */
  private lean(dt: number): void {
    this.rocking = Math.max(0, this.rocking - dt * 1.3);
    const rocks = this.since === null || this.isStill ? 0 : Math.sin(this.since * 17) * this.rocking ** 2 * 0.03;
    this.group.rotation.x = approach(this.group.rotation.x, this.pulled * 0.035 - rocks, 20, dt);
  }
  private shine(dt: number): void {
    const isOn = this.since === null || this.isPaid;
    this.power = approach(this.power, isOn ? 1 : 0.03, isOn ? 3 : 4.5, dt);
    this.bulbs.material.color.copy(WARM).multiplyScalar(this.power * 1.7);
  }
  override dispose(): void {
    super.dispose();
    this.bulbs.dispose();
    this.bulbs.material.dispose();
  }
}
/** Over the back of the pig, once it has turned round. */
const SLOT = new THREE.Vector3(-0.03, PANEL.middle + 0.1, PANEL.z + 0.08);
