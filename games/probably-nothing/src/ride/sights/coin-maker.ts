import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { Grip } from "../../play/hands.ts";
import { board, Label, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { springs } from "../rooms/people.ts";
import { coin, type Stamp } from "./coins.ts";
import { ball, cutTorus, framedDog, sittingCat } from "./shapes.ts";
import { comesRound, Sight, type SightHost, type Spot } from "./sight.ts";

/** Seconds from one coin to the next, and from the start of a round until it drops out. */
const EVERY = 2.8;
const OUT = 1.05;
const RADIUS = 0.2;
/** How thick it is, lying down. */
const FLAT = RADIUS * 0.17;
/** So many lie about before the first is used again. By then nobody is there any more. */
const LYING = 5;
const SLOT = { y: 0.5, z: 0.36 };
const LANDS = { after: 0.42, z: 0.72 };
const ROLLS = { until: 1.5, falls: 1.95 };
/** The coin for whoever has pressed the machine: up before their eyes, once round, and down on the floor. */
const YOURS = { up: 0.5, turns: 2.4, over: 3 };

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
    this.grip = { id: `coin-maker-${spot.hall}`, verb: "press", on: this.group, object: press.body, radius: 0.45, enabled: false, onPress: () => this.makeYours() };
    host.hands.add(this.grip);
    this.show(this.machine, ...this.coins, this.yours);
  }
  private makeYours(): void {
    if (this.clock - this.pressedAt < YOURS.over) return;
    this.pressedAt = this.clock;
    this.host.services.audio.pop(0.8);
  }
  /** Runs for whoever wants no motion as well: what they press answers. */
  private clock = 0;
  /** What stands around it, before a round's coin is out and after. `round` counts from 0. */
  protected abstract others(round: number, part: number): void;
  protected pose(time: number): void {
    const round = Math.floor(time / EVERY);
    const part = time - round * EVERY;
    const strikes = hump(part, OUT, 0.13);
    this.wheel.rotation.z = -Math.PI * 2 * smoothstep(0.05, OUT, part);
    this.plunger.position.y = 0.1 * smoothstep(0.1, OUT - 0.15, part) * (part < OUT ? 1 : 0) - strikes * 0.05;
    // Down, and as much wider. Then it stands up straighter than it is, because it is proud.
    const proud = hump(part, OUT + 0.45, 0.4) * 0.05;
    this.machine.scale.set(1 + strikes * 0.05 - proud * 0.5, 1 - strikes * 0.08 + proud, 1 + strikes * 0.05 - proud * 0.5);
    for (const [i, made] of this.coins.entries()) {
      // The last one of these that has dropped out by now.
      const turn = Math.floor((round - (part < OUT ? 1 : 0) - i) / LYING);
      const number = turn * LYING + i;
      made.visible = number >= 0;
      if (made.visible) this.drop(made, i, time - number * EVERY - OUT);
    }
    this.others(round, part);
    this.showYours(this.clock - this.pressedAt);
  }
  private drop(made: THREE.Group, i: number, age: number): void {
    const flies = clamp(age / LANDS.after, 0, 1);
    const rolled = smoothstep(LANDS.after, ROLLS.until, age) * (0.3 + (i % 3) * 0.16);
    const falls = springs(clamp((age - ROLLS.until) / (ROLLS.falls - ROLLS.until), 0, 1));
    const z = SLOT.z + (LANDS.z + (i % 2) * 0.3 - SLOT.z) * flies;
    made.position.set(this.rolls * rolled, SLOT.y * (1 - flies ** 2) + RADIUS * flies ** 2 + 0.1 * Math.sin(flies * Math.PI) - (RADIUS - FLAT) * falls, z);
    made.rotation.set(-(Math.PI / 2) * falls, 0, (-this.rolls * rolled) / RADIUS);
  }
  private showYours(ago: number): void {
    this.yours.visible = ago < 1e3;
    if (!this.yours.visible) return;
    const up = springs(clamp(ago / YOURS.up, 0, 1)) * (1 - smoothstep(YOURS.turns, YOURS.over, ago));
    this.yours.position.set(this.rolls * 0.42, FLAT + 0.02 + up * 1.15, 0.85);
    this.yours.rotation.set(-(Math.PI / 2) * (1 - up), this.host.services.gfx.reducedMotion ? 0 : Math.PI * 2 * smoothstep(YOURS.up, YOURS.up + 0.9, ago), 0);
    this.yours.scale.setScalar(1.15 + up * 0.35);
  }
  override update(dt: number): void {
    this.clock += dt;
    super.update(dt);
    this.grip.enabled = this.group.visible && this.ahead > 0.4 && this.ahead < 9 && this.clock - this.pressedAt > YOURS.over;
  }
  protected override sounds(before: number, time: number): void {
    const { audio } = this.host.services;
    if (comesRound(before, time, OUT, EVERY)) audio.pop(1.25, 0.45);
    if (comesRound(before, time, OUT + ROLLS.falls, EVERY)) audio.plate();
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
/** The machine that stands at every seaside: a wheel to turn, a slot to look into, and a press on top. Lemon and tomato, on four reels of wool. */
async function press(): Promise<Press> {
  const [LEMON, TOMATO] = ["#ffd23f", "#e2523f"];
  const body = new Workbench("coin maker");
  body.add("gloss", put(board(0.76, 0.72, 0.56, 0.13), 0, 0.56, 0), LEMON);
  for (const y of [0.24, 0.93]) body.add("gloss", put(board(0.86, 0.13, 0.66, 0.06), 0, y, 0), TOMATO);
  // The slot has a lip under it, for a coin to slide off.
  body.add("gloss", put(board(0.5, 0.17, 0.05, 0.022), 0, 0.42, 0.265), "#5a3a6e").add("gloss", put(board(0.54, 0.05, 0.2, 0.022), 0, 0.33, 0.34, { tilt: 0.25 }), TOMATO);
  body.add("gloss", put(turned(0.2, 0.26, 0.12, 24, 0.04), 0, 1.03, 0), LEMON);
  for (const side of [-1, 1]) {
    for (const z of [-0.2, 0.2]) {
      body.add("wood", put(turned(0.13, 0.13, 0.16, 20, 0.03), side * 0.3, 0.13, z, { lean: Math.PI / 2 }));
      body.add("knit", put(turned(0.1, 0.1, 0.1, 18, 0.03), side * 0.42, 0.13, z, { lean: Math.PI / 2 }), side * z > 0 ? "#8fd0bd" : "#f79ab5");
    }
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

/** It has made a coin of the cat. The cat has seen better coins. */
export class CatCoin extends CoinMaker {
  private readonly head: THREE.Group;
  private readonly side: number;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const { body, head } = sittingCat();
    return new CatCoin(host, spot, await madeFor(["cat"]), await body, await head);
  }
  private constructor(host: SightHost, spot: Spot, made: Made, body: THREE.Group, head: THREE.Group) {
    super(host, { ...spot, x: 1.85 }, made);
    [this.head, this.side] = [head, spot.side];
    const cat = new THREE.Group();
    head.position.y = 0.3;
    cat.add(body, head);
    cat.position.set(-spot.side * 0.78, 0, 0.75);
    cat.scale.setScalar(1.35);
    this.show(cat);
  }
  protected others(_round: number, part: number): void {
    // It looks once, and then very much at something else.
    const looks = smoothstep(OUT + 0.1, OUT + 0.3, part) * (1 - smoothstep(OUT + 0.6, OUT + 0.85, part));
    const turnsAway = smoothstep(OUT + 0.6, OUT + 0.85, part) * (1 - smoothstep(EVERY - 0.25, EVERY, part));
    this.head.rotation.set(-0.35 * turnsAway + 0.2 * looks, this.side * (0.7 * looks - 0.9 * turnsAway), 0);
  }
}

/** Three steps, so that one doesn't stand before another. */
const STEPS = [0.14, 0.42, 0.7] as const;
/** Food coins: whatever is on the table gets one. */
export class FoodCoins extends CoinMaker {
  private readonly foods: readonly THREE.Group[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const yam = new Workbench("yam for a coin").add("felt", ball(0.13, 0, 0.12, 0, [1.55, 0.95, 0.95], 20), "#ee7f4c").add("felt", ball(0.04, 0.2, 0.14, 0), "#c25a35");
    const lemon = new Workbench("lemon for a coin").add("felt", ball(0.13, 0, 0.13, 0, [1.25, 1, 1], 20), "#ffe04d").add("felt", ball(0.045, 0.165, 0.13, 0), "#ffe04d").add("felt", ball(0.045, -0.165, 0.13, 0), "#ffe04d").add("felt", ball(0.06, 0.05, 0.28, 0, [1.3, 0.35, 0.7]), "#5fa364");
    const loaf = new Workbench("loaf for a coin").add("felt", ball(0.13, 0, 0.11, 0, [1.55, 0.95, 1], 20), "#d98d4a");
    for (const x of [-0.09, 0, 0.09]) loaf.add("felt", put(board(0.03, 0.03, 0.2, 0.012), x, 0.225 - Math.abs(x) * 0.2, 0.01, { turn: 0.4 }), PAINT.cream);
    const table = new Workbench("table for food");
    for (const [i, high] of STEPS.entries()) table.add("wood", put(board(0.5, high - 0.03, 0.36, 0.05), 0, high / 2 - 0.01, (1 - i) * 0.35)).add("cloth", put(board(0.54, 0.04, 0.37, 0.018), 0, high - 0.02, (1 - i) * 0.35), "#fff3df");
    const [stand, ...foods] = await Promise.all([table, yam, lemon, loaf].map((bench) => bench.glue()));
    return new FoodCoins(host, spot, await madeFor(["yam", "lemon", "loaf"]), stand!, foods);
  }
  private constructor(host: SightHost, spot: Spot, made: Made, stand: THREE.Group, foods: THREE.Group[]) {
    super(host, { ...spot, x: 1.9 }, made);
    this.foods = foods;
    const table = new THREE.Group();
    table.add(stand, ...foods);
    table.position.set(-spot.side * 0.72, 0, 0.15);
    for (const [i, food] of foods.entries()) food.position.z = (1 - i) * 0.35;
    this.show(table);
  }
  protected others(round: number, part: number): void {
    // Whose turn it is jumps for joy.
    for (const [i, food] of this.foods.entries()) {
      const jumps = round % LYING % 3 === i ? Math.sin(clamp((part - OUT - 0.1) / 0.5, 0, 1) * Math.PI) : 0;
      food.position.y = STEPS[i]! + jumps * 0.24;
      food.scale.set(1 - jumps * 0.08, 1 + jumps * 0.12, 1 - jumps * 0.08);
    }
  }
}

/** Three famous pictures of a dog wait for theirs. The last has kept its hat on. */
export class DogCoins extends CoinMaker {
  private readonly dogs: readonly THREE.Group[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [made, ...dogs] = await Promise.all([madeFor(["dog", "dog", "dogInAHat"]), framedDog("#f7cf7a"), framedDog("#8fd6b0"), framedDog("#8dbdf5", "#ff9fc0")]);
    return new DogCoins(host, spot, made, dogs);
  }
  private constructor(host: SightHost, spot: Spot, made: Made, dogs: THREE.Group[]) {
    super(host, { ...spot, x: 1.4, into: 8.6 }, made);
    this.dogs = dogs;
    for (const [i, dog] of dogs.entries()) dog.position.set(spot.side * (0.62 + i * 0.36), 0, 1.1 + i * 1.05);
    for (const dog of dogs) dog.scale.setScalar(0.86);
    this.show(...dogs);
  }
  protected others(round: number, part: number): void {
    for (const [i, dog] of this.dogs.entries()) {
      const isServed = round % LYING % 3 === i;
      const hops = Math.abs(Math.sin(clamp((part - OUT - (isServed ? 0.1 : 0.9 + i * 0.12)) / (isServed ? 0.9 : 0.35), 0, 1) * Math.PI * (isServed ? 2 : 1)));
      dog.position.y = hops * (isServed ? 0.2 : 0.07);
      dog.rotation.z = Math.sin(clamp((part - OUT) / 1.2, 0, 1) * Math.PI * 2) * (isServed ? 0.08 : 0.03);
    }
  }
}

/** Nobody has asked for any of these. It has run out of things to make a coin of, and makes one of itself. */
export class CoinOfItself extends CoinMaker {
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const heap = new Workbench("far too many coins");
    const colors = ["#ffc83d", "#ffd76b", "#f7a94a", "#ffe08a", "#8fd6b0", "#f79ab5"];
    for (let i = 0; i < 84; i++) {
      const [angle, out] = [i * 2.4, Math.sqrt((i + 0.5) / 84)];
      const high = 0.46 * (1 - out ** 1.5) + 0.03;
      heap.add("gloss", put(turned(0.12, 0.12, 0.045, 14, 0.016), Math.cos(angle) * out * 0.95, high, Math.sin(angle) * out * 1.05, { tilt: Math.sin(i * 1.7) * 0.5 + Math.sin(angle) * 0.4 * out, lean: -Math.cos(angle) * 0.5 * out + Math.sin(i * 2.9) * 0.3 }), colors[(i * 5) % 11 % colors.length]!);
    }
    heap.add("gloss", ball(0.86, 0, -0.02, 0, [1, 0.48, 1.05], 20), "#f2b63a");
    const [made, coins] = await Promise.all([madeFor(["press"]), heap.glue()]);
    return new CoinOfItself(host, spot, made, coins);
  }
  private constructor(host: SightHost, spot: Spot, made: Made, heap: THREE.Group) {
    super(host, { ...spot, x: 1.95 }, made);
    heap.position.z = -0.1;
    this.show(heap);
  }
  protected others(): void {}
}
