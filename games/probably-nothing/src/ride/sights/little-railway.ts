import type * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { board, cord, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import { ball } from "./shapes.ts";
import { Sight, type SightHost, type Spot } from "./sight.ts";

/** Metres of track, from where it begins, and the place on it of the box where its postcard goes up. */
const LONG = 22;
const STATION = 18.6;
/** It sets off as the wagon comes, and is overtaken by it. */
const TRAIN = { from: 1.4, speed: 5.4, brakes: 1.6 };
const CARS = 6;
const SIZE = 1.35;
const GAP = 0.36 * SIZE;
const ARRIVES = (STATION - TRAIN.from) / TRAIN.speed + TRAIN.brakes / 2;
const BLUE = "#4f86f0";

/** A small blue railway beside the large one, full of people. For all of them together, one postcard goes up to our side. */
export class LittleRailway extends Sight {
  protected readonly still = ARRIVES + 1;
  private readonly cars: readonly THREE.Group[];
  private readonly postcard: THREE.Group;
  private readonly flag: THREE.Group;
  private readonly side: number;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const postcard = new Workbench("one postcard").add("paper", put(board(0.34, 0.23, 0.02, 0.008), 0, 0, 0), "#fff6e4").add("paper", put(board(0.07, 0.08, 0.028, 0.006), 0.11, 0.05, 0), "#ee8a7a");
    for (const y of [0.03, -0.02, -0.07]) postcard.add("paper", put(board(0.14, 0.016, 0.026, 0.004), -0.07, y, 0), "#9a86c8");
    const flag = new Workbench("flag of a letter box").add("paint", put(board(0.04, 0.24, 0.04, 0.015), 0, 0.12, 0), PAINT.yellow, 0).add("paint", put(board(0.04, 0.1, 0.14, 0.015), 0, 0.2, 0.06), PAINT.yellow, 0);
    const [way, engine, card, mast, ...rest] = await Promise.all([track(spot.side), blueEngine(), postcard.glue(), flag.glue(), ...Array.from({ length: CARS - 1 }, (_, i) => blueCar(i))]);
    for (const car of [engine, ...rest]) car.scale.setScalar(SIZE);
    return new LittleRailway(host, spot, way, [engine, ...rest], card, mast);
  }
  private constructor(host: SightHost, spot: Spot, way: THREE.Group, cars: THREE.Group[], postcard: THREE.Group, flag: THREE.Group) {
    super(host, { ...spot, into: 1.5, x: 1.3, turn: 0 });
    [this.cars, this.postcard, this.flag, this.side] = [cars, postcard, flag, spot.side];
    this.show(way, ...cars, postcard, flag);
  }
  /** It goes on through its hall and the next. */
  protected override get length(): number {
    return LONG;
  }
  /** So that the wagon comes to the letter box just before the postcard does. */
  protected override get begins(): number {
    return 17;
  }
  protected pose(time: number): void {
    const { side } = this;
    const rolls = Math.min(time, ARRIVES - TRAIN.brakes);
    const slows = clamp((time - ARRIVES + TRAIN.brakes) / TRAIN.brakes, 0, 1);
    const at = TRAIN.from + TRAIN.speed * (rolls + TRAIN.brakes * (slows - slows ** 2 / 2));
    for (const [i, car] of this.cars.entries()) {
      const along = Math.max(0.2, at - i * GAP);
      car.position.set(0, 0.075 + Math.abs(Math.sin(along * 5 + i)) * 0.012 * (1 - slows), -along);
      car.rotation.z = Math.sin(along * 3.1 + i) * 0.03 * (1 - slows);
    }
    // Up the string, along, and into the letter box beside our rails.
    const up = smoothstep(ARRIVES + 0.1, ARRIVES + 1, time);
    const goesIn = smoothstep(ARRIVES + 1, ARRIVES + 1.5, time);
    this.postcard.position.set(side * (0.06 - up * 0.06), 0.42 + up * 0.72 - goesIn * 0.3, -STATION - 0.35);
    this.postcard.rotation.set(0, 0, Math.sin(time * 3) * 0.08 * (1 - goesIn));
    this.postcard.scale.setScalar(1 - goesIn * 0.7);
    this.postcard.visible = goesIn < 1;
    this.flag.position.set(0.2, 0.55, -STATION - 0.55);
    this.flag.rotation.x = 1.4 * (1 - smoothstep(ARRIVES + 1.4, ARRIVES + 1.7, time));
  }
  protected override sounds(before: number, time: number): void {
    if (before < ARRIVES + 1.5 && time >= ARRIVES + 1.5) this.host.services.audio.pop(1.1, 0.5);
  }
}
/** The next hall belongs to it as well. */
export const LITTLE_RAILWAY_HALLS = Math.ceil((LONG + 1.5) / HALL_LENGTH);

function track(side: number): Promise<THREE.Group> {
  const bench = new Workbench("small blue railway");
  for (const x of [-0.125, 0.125]) for (let z = 0; z < LONG; z += 2) bench.add("paint", put(board(0.035, 0.035, 2, 0.012), x, 0.062, -z - 1), BLUE, 0);
  for (let z = 0.2; z < LONG; z += 0.42) bench.add("wood", put(board(0.4, 0.04, 0.12, 0.015), 0, 0.025, -z));
  for (const z of [0, LONG]) bench.add("paint", put(board(0.34, 0.2, 0.1, 0.04), 0, 0.12, -z), "#ee8a7a", 0);
  // The mast with the string, and our letter box.
  const z = -STATION - 0.55;
  bench.add("paint", put(turned(0.045, 0.05, 1.5, 14, 0.02), side * 0.26, 0.75, z + 0.2), PAINT.cream, 0).add("paint", ball(0.075, side * 0.26, 1.52, z + 0.2), PAINT.yellow, 0);
  bench.add("felt", cord([[side * 0.26, 1.45, z + 0.2], [0, 1.4, z + 0.2], [0, 0.4, z + 0.2]], 0.012, 20), "#fff6e8");
  bench.add("gloss", put(turned(0.2, 0.2, 0.66, 24, 0.05), 0, 0.42, z), "#e2523f").add("gloss", put(turned(0.18, 0.23, 0.14, 24, 0.05), 0, 0.8, z), "#e2523f").add("gloss", put(turned(0.22, 0.22, 0.08, 24, 0.03), 0, 0.08, z), "#7a5a92");
  bench.add("gloss", put(board(0.22, 0.05, 0.04, 0.015), 0, 0.63, z + 0.19), "#4a3a6a").add("gloss", put(board(0.18, 0.14, 0.04, 0.012), 0, 0.46, z + 0.185), PAINT.cream);
  return bench.glue();
}
const addWheels = (bench: Workbench, half: number) => {
  for (const x of [-1, 1]) for (const z of [-half, half]) bench.add("gloss", put(turned(0.055, 0.055, 0.045, 16, 0.015), x * 0.095, 0.05, z, { lean: Math.PI / 2 }), "#f7cf7a");
};
/** They go along -z. */
function blueEngine(): Promise<THREE.Group> {
  const bench = new Workbench("small blue engine").add("gloss", put(board(0.2, 0.06, 0.32, 0.025), 0, 0.1, 0), PAINT.cream).add("gloss", put(turned(0.095, 0.095, 0.2, 20, 0.03), 0, 0.2, -0.06, { tilt: Math.PI / 2 }), BLUE);
  bench.add("gloss", put(board(0.2, 0.24, 0.14, 0.04), 0, 0.24, 0.1), BLUE).add("gloss", put(board(0.25, 0.045, 0.2, 0.02), 0, 0.37, 0.1), PAINT.cream).add("gloss", put(turned(0.05, 0.03, 0.12, 14, 0.015), 0, 0.33, -0.1), PAINT.cream);
  addWheels(bench, 0.1);
  return bench.glue();
}
const COATS = ["#ee8a7a", "#f7cf7a", "#8fd0bd", "#f79ab5", "#c9b3f0", "#ffb06b"] as const;
/** Six very small people in each. */
function blueCar(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`small blue car ${i}`).add("gloss", put(board(0.22, 0.12, 0.32, 0.04), 0, 0.13, 0), i % 2 ? "#8dbdf5" : BLUE);
  addWheels(bench, 0.1);
  for (let seat = 0; seat < 6; seat++) {
    const [x, z] = [seat % 2 ? 0.055 : -0.055, (Math.floor(seat / 2) - 1) * 0.1];
    bench.add("paint", ball(0.045, x, 0.215, z, [1, 1.1, 1], 10), COATS[(seat + i * 2) % COATS.length], 0).add("wood", ball(0.046, x, 0.29, z, [1, 1, 1], 10), "#ffe8c8");
  }
  return bench.glue();
}
