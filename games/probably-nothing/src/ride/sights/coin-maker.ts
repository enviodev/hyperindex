import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import type { Grip } from "../../play/hands.ts";
import { board, Label, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { springs } from "../rooms/people.ts";
import { coin, type Stamp } from "./coins.ts";
import { type Lap, lapAt, lapNumber, type Laps, passes } from "./laps.ts";
import { ball, cutTorus } from "./shapes.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** Seconds from one coin to the next, and from the start of a round until it drops out. */
const EVERY = 2.8;
const OUT = 1.05;
const RADIUS = 0.2;
/** How thick it is, lying down. */
const FLAT = RADIUS * 0.17;
/** So many lie about before the first is needed again. */
const LYING = 5;
/** `inside` of the machine nothing is seen of it, and it takes so many seconds from there. */
const SLOT = { y: 0.5, z: 0.36, inside: 0.16, seconds: 0.12 };
const LANDS = { after: 0.42, z: 0.72 };
const ROLLS = { until: 1.35, falls: 1.74 };
/** The oldest gets up when a new one has come, and rolls round the machine to where nobody sees it. From, over and to, `x` on the way to the wall. */
const LEAVES = { from: OUT + 0.45, stands: 0.25, seconds: 1.2, over: { x: 0.95, z: 0.3 }, to: { x: 0.05, z: -0.6 } };
/** Now and then one comes out as thin as a leaf, and comes down like one. */
const LEAF = { thin: 0.12, falls: 1.1, sways: 0.24 };
/** The coin for whoever has pressed the machine: up before their eyes, once round, and down on the floor. */
const YOURS = { up: 0.5, turns: 2.4, over: 3 };

/** Whatever has landed is heard, a leaf as well. */
const landsAt = ({ isFumble }: Lap): number => (isFumble ? OUT + LEAF.falls : OUT + ROLLS.falls);
const hump = (t: number, at: number, wide: number) => Math.max(0, 1 - Math.abs(t - at) / wide);

/** The press that makes a coin of whatever it meets. It takes a second, and that is what there is to know about it. */
export abstract class CoinMaker extends Sight {
  protected readonly still = OUT + EVERY + 1.7;
  private readonly machine: THREE.Group;
  private readonly wheel: THREE.Group;
  private readonly plunger: THREE.Group;
  private readonly coins: readonly THREE.Group[];
  private readonly yours = new THREE.Group();
  private readonly grip: Grip;
  private pressedAt = -Infinity;
  /** From then on it lies on the floor, and gets up from there. */
  private isOnTheFloor = false;
  /** The way to the wall. The coins go there, and under the shelf. */
  private readonly rolls: 1 | -1;

  protected constructor(host: SightHost, spot: Spot, { press, coins, yours }: Made) {
    super(host, spot);
    [this.machine, this.wheel, this.plunger] = [new THREE.Group(), press.wheel, press.plunger];
    this.rolls = spot.side;
    this.machine.add(press.body, press.wheel, press.plunger);
    this.coins = Array.from({ length: LYING }, (_, i) => coins[i % coins.length]!.clone());
    const words = new Label([{ text: "YOU", size: 120 }, { text: "1 OF 1", size: 74 }], 0.3, 0.3, { background: "#fff6e4", ink: "#4a2a5a" }, 0.3);
    words.mesh.geometry.dispose();
    words.mesh.geometry = new THREE.CircleGeometry(0.15, 32) as unknown as THREE.PlaneGeometry;
    words.mesh.position.z = FLAT + 0.012;
    this.yours.add(yours, words.mesh);
    this.grip = { id: `coin-maker-${spot.hall}`, verb: "press", clicks: "quiet", on: this.group, object: press.body, radius: 0.45, enabled: false, onPress: () => this.makeYours() };
    host.hands.add(this.grip);
    this.show(this.machine, ...this.coins, this.yours);
  }
  private makeYours(): void {
    if (this.clock - this.pressedAt < YOURS.over) return;
    this.isOnTheFloor = this.pressedAt > -Infinity;
    this.pressedAt = this.clock;
    const { audio } = this.host.services;
    audio.from(this.point, () => audio.pop(0.8));
  }
  /** Runs for whoever wants no motion as well: what they press answers. */
  private clock = 0;
  /** What stands around it, before a round's coin is out and after. */
  protected abstract others(lap: Lap): void;
  private get laps(): Laps {
    return { every: EVERY, seed: this.seed };
  }
  protected pose(time: number): void {
    const now = lapAt(time, this.laps);
    const { lap: round, part } = now;
    const strikes = hump(part, OUT, 0.13);
    this.wheel.rotation.z = -Math.PI * 2 * smoothstep(0.05, OUT, part);
    this.plunger.position.y = 0.1 * smoothstep(0.1, OUT - 0.15, part) * (part < OUT ? 1 : 0) - strikes * 0.05;
    // Down, and as much wider. Then it stands up straighter than it is, because it is proud.
    const proud = hump(part, OUT + 0.45, 0.4) * (now.isFumble ? -0.03 : 0.05);
    this.machine.scale.set(1 + strikes * 0.05 - proud * 0.5, 1 - strikes * 0.08 + proud, 1 + strikes * 0.05 - proud * 0.5);
    for (const [i, made] of this.coins.entries()) {
      // The last one of these that has dropped out by now, or is about to.
      const turn = Math.floor((round - (part < OUT - SLOT.seconds ? 1 : 0) - i) / LYING);
      const number = turn * LYING + i;
      made.visible = number >= 0;
      if (made.visible) this.drop(made, i, time, number, number === round - LYING + 1 ? part : number <= round - LYING ? EVERY : 0);
    }
    this.others(now);
    this.showYours(this.clock - this.pressedAt);
  }
  /** `leaves` is the second of the lap in which it has to be gone, or 0. */
  private drop(made: THREE.Group, i: number, time: number, number: number, leaves: number): void {
    const { begins, isFumble } = lapNumber(number, this.laps);
    const age = time - begins - OUT;
    const flies = clamp(age / (isFumble ? LEAF.falls : LANDS.after), 0, 1);
    const sways = isFumble ? Math.sin(flies * Math.PI * 3) * (1 - flies) : 0;
    const rolled = isFumble ? 0.1 * flies : smoothstep(LANDS.after, ROLLS.until, age) * (0.3 + (i % 3) * 0.16);
    const stands = smoothstep(LEAVES.from, LEAVES.from + LEAVES.stands, leaves);
    const falls = (isFumble ? smoothstep(0, 0.4, age) : springs(clamp((age - ROLLS.until) / (ROLLS.falls - ROLLS.until), 0, 1))) * (1 - stands);
    const slides = clamp(age / SLOT.seconds + 1, 0, 1);
    const z = SLOT.inside + (SLOT.z - SLOT.inside) * slides + (LANDS.z + (i % 2) * 0.3 - SLOT.z) * flies;
    const down = isFumble ? flies : flies ** 2;
    const [tilt, thin] = [(Math.PI / 2) * falls, isFumble ? LEAF.thin : 1];
    // So high is its middle when it stands on its edge like that: it rocks on the floor, and not into it.
    const high = RADIUS * Math.abs(Math.cos(tilt)) + FLAT * thin * Math.sin(tilt);
    made.position.set(this.rolls * (rolled + sways * LEAF.sways), SLOT.y * (1 - down) + RADIUS * down + 0.1 * Math.sin(flies * Math.PI) - (RADIUS - high) * flies, z);
    made.rotation.set(-tilt, 0, (-this.rolls * rolled) / RADIUS + sways * 0.5, "YXZ");
    made.scale.z = thin;
    if (stands > 0) this.leave(made, smoothstep(LEAVES.from + LEAVES.stands, LEAVES.from + LEAVES.stands + LEAVES.seconds, leaves));
  }
  /** On its edge from where it stands now, along a bend. */
  private leave(made: THREE.Group, share: number): void {
    const { over, to } = LEAVES;
    const [x, z] = [Math.abs(made.position.x), made.position.z];
    const along = (from: number, by: number, end: number) => from * (1 - share) ** 2 + 2 * by * share * (1 - share) + end * share ** 2;
    const ahead = (from: number, by: number, end: number) => (by - from) * (1 - share) + (end - by) * share;
    made.position.set(this.rolls * along(x, over.x, to.x), made.position.y, along(z, over.z, to.z));
    // First it turns to where it goes.
    made.rotation.y = Math.atan2(-ahead(z, over.z, to.z), this.rolls * ahead(x, over.x, to.x)) * smoothstep(0, 0.2, share);
    made.rotation.z -= (share * LEAVES.over.x * 2) / RADIUS;
  }
  private showYours(ago: number): void {
    this.yours.visible = ago < 1e3;
    if (!this.yours.visible) return;
    const up = springs(clamp(ago / YOURS.up, 0, 1)) * (1 - smoothstep(YOURS.turns, YOURS.over, ago));
    // The first time it comes out of the slot as all the others do.
    const comes = this.isOnTheFloor ? 1 : smoothstep(0, YOURS.up, ago);
    const lies = this.isOnTheFloor || ago > YOURS.up ? 1 : 0;
    this.yours.position.set(this.rolls * 0.42 * comes, lerp(SLOT.y, FLAT + 0.02 + up * 1.15, comes), lerp(SLOT.inside, 0.85, comes));
    this.yours.rotation.set(-(Math.PI / 2) * (1 - up) * lies, this.host.services.gfx.reducedMotion ? 0 : Math.PI * 2 * smoothstep(YOURS.up, YOURS.up + 0.9, ago), 0);
    this.yours.scale.setScalar(1.15 + up * 0.35);
  }
  override update(dt: number): void {
    this.clock += dt;
    super.update(dt);
    this.grip.enabled = this.group.visible && this.ahead > 0.4 && this.ahead < 9 && this.clock - this.pressedAt > YOURS.over;
  }
  protected override sounds(before: number, time: number): void {
    const { audio } = this.host.services;
    if (passes(before, time, OUT, this.laps)) audio.pop(1.25, 0.45);
    if (passes(before, time, landsAt, this.laps)) audio.plate();
  }
  override dispose(): void {
    this.host.hands.remove(this.grip);
    super.dispose();
  }
}

interface Press {
  body: THREE.Group;
  wheel: THREE.Group;
  plunger: THREE.Group;
}
/** The machine that stands at every seaside: a wheel to turn, a slot to look into, and a press on top. Lemon and tomato, on four wooden feet. */
async function press(): Promise<Press> {
  const [LEMON, TOMATO] = ["#ffd23f", "#e2523f"];
  const body = new Workbench("coin maker");
  body.add("gloss", put(board(0.76, 0.72, 0.56, 0.13), 0, 0.56, 0), LEMON);
  for (const y of [0.24, 0.93]) body.add("gloss", put(board(0.86, 0.13, 0.66, 0.06), 0, y, 0), TOMATO);
  // The slot has a lip under it, for a coin to slide off.
  body.add("gloss", put(board(0.5, 0.17, 0.05, 0.022), 0, 0.42, 0.265), "#5a3a6e").add("gloss", put(board(0.54, 0.05, 0.2, 0.022), 0, 0.33, 0.34, { tilt: 0.25 }), TOMATO);
  body.add("gloss", put(turned(0.2, 0.26, 0.12, 24, 0.04), 0, 1.03, 0), LEMON);
  for (const side of [-1, 1]) {
    for (const z of [-0.2, 0.2]) body.add("wood", put(turned(0.07, 0.1, 0.2, 18, 0.02), side * 0.3, 0.1, z));
  }
  const wheel = new Workbench("coin maker's wheel").add("gloss", cutTorus(0.2, 0.045, Math.PI * 2), TOMATO).add("gloss", ball(0.07, 0, 0, 0, [1, 1, 0.7]), PAINT.cream);
  for (const turn of [0, 1, 2]) wheel.add("gloss", put(board(0.4, 0.05, 0.05, 0.02), 0, 0, 0, { lean: (turn * Math.PI) / 3 }), TOMATO);
  wheel.add("gloss", put(turned(0.04, 0.045, 0.14, 14, 0.018), 0.2, 0, 0.08, { tilt: Math.PI / 2 }), PAINT.cream);
  const plunger = new Workbench("coin maker's press").add("gloss", put(turned(0.075, 0.075, 0.24, 16, 0.02), 0, 1.14, 0), PAINT.cream).add("gloss", plain(new THREE.SphereGeometry(0.14, 20, 14).scale(1, 0.75, 1).translate(0, 1.3, 0)), TOMATO);
  const parts = await Promise.all([body.glue(), wheel.glue(), plunger.glue()]);
  parts[1].position.set(0, 0.7, 0.33);
  return { body: parts[0], wheel: parts[1], plunger: parts[2] };
}

interface Made {
  press: Press;
  /** One of each that it makes, in turn, and the blank one for whoever presses it. */
  coins: readonly THREE.Group[];
  yours: THREE.Group;
}
const madeFor = async (stamps: readonly Stamp[]): Promise<Made> => {
  const [machine, yours, ...coins] = await Promise.all([press(), coin("plain", RADIUS), ...stamps.map((stamp) => coin(stamp, RADIUS))]);
  return { press: machine, yours, coins };
};

/** Three steps, so that one doesn't stand before another. */
const STEPS = [0.14, 0.42, 0.7] as const;
/** The very next day: whatever else is in the kitchen gets a coin, and the noodles are first. */
export class FoodCoins extends CoinMaker {
  private readonly foods: readonly THREE.Group[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const yam = new Workbench("yam for a coin").add("felt", ball(0.13, 0, 0.12, 0, [1.55, 0.95, 0.95], 20), "#ee7f4c").add("felt", ball(0.04, 0.2, 0.14, 0), "#c25a35");
    const lemon = new Workbench("lemon for a coin").add("felt", ball(0.13, 0, 0.13, 0, [1.25, 1, 1], 20), "#ffe04d").add("felt", ball(0.045, 0.165, 0.13, 0), "#ffe04d").add("felt", ball(0.045, -0.165, 0.13, 0), "#ffe04d").add("felt", ball(0.06, 0.05, 0.28, 0, [1.3, 0.35, 0.7]), "#5fa364");
    const noodles = new Workbench("noodles for a coin").add("gloss", put(turned(0.2, 0.09, 0.15, 24, 0.02), 0, 0.08, 0), "#e2523f").add("felt", ball(0.175, 0, 0.15, 0, [1, 0.3, 1], 18), "#ffe7a8");
    for (let i = 0; i < 5; i++) noodles.add("felt", cutTorus(0.05 + (i % 3) * 0.025, 0.014, Math.PI * 2).rotateX(Math.PI / 2 + Math.sin(i * 2) * 0.4).translate(Math.sin(i * 2.4) * 0.07, 0.2, Math.cos(i * 2.4) * 0.07), "#fff3c9");
    for (const x of [0.02, 0.07]) noodles.add("wood", put(turned(0.012, 0.012, 0.4, 8, 0.004), x, 0.33, -0.02, { lean: -0.5 }));
    const table = new Workbench("table for food");
    for (const [i, high] of STEPS.entries()) table.add("wood", put(board(0.5, high - 0.03, 0.36, 0.05), 0, high / 2 - 0.01, (1 - i) * 0.35)).add("cloth", put(board(0.54, 0.04, 0.37, 0.018), 0, high - 0.02, (1 - i) * 0.35), "#fff3df");
    const [stand, ...foods] = await Promise.all([table, noodles, lemon, yam].map((bench) => bench.glue()));
    return new FoodCoins(host, spot, await madeFor(["noodle", "lemon", "yam"]), stand!, foods);
  }
  private constructor(host: SightHost, spot: Spot, made: Made, stand: THREE.Group, foods: THREE.Group[]) {
    super(host, { ...spot, x: 1.94 }, made);
    this.foods = foods;
    const table = new THREE.Group();
    table.add(stand, ...foods);
    table.position.set(-spot.side * 0.72, 0, 0.15);
    for (const [i, food] of foods.entries()) food.position.z = (1 - i) * 0.35;
    this.show(table);
  }
  protected others({ lap, part, isFumble }: Lap): void {
    // Whose turn it is jumps for joy, if there is any.
    for (const [i, food] of this.foods.entries()) {
      const jumps = lap % LYING % 3 === i ? Math.sin(clamp((part - OUT - 0.1) / 0.5, 0, 1) * Math.PI) * (isFumble ? 0.25 : 1) : 0;
      food.position.y = STEPS[i]! + jumps * 0.24;
      food.scale.set(1 - jumps * 0.08, 1 + jumps * 0.12, 1 - jumps * 0.08);
    }
  }
}
