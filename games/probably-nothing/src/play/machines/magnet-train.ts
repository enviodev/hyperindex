import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { eggFront, face } from "../../world/face.ts";
import { board, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Hamster } from "./hamster.ts";
import { Jury } from "./jury.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Metres a second at which the line goes by under it, whoever pulls. */
const SPEED = 0.55;
const TRACK = { half: 1.17, z: 0.04, top: 0.045, gauge: 0.15, sleepers: 13 };
const WHEEL = { radius: 0.06, y: TRACK.top + 0.06 };
const MAGNET = 0.03;
/** It goes to the left. The hamsters are in front, and somebody has to push from behind. */
const HAMSTERS = { x: -0.42, length: 0.72 };
const DECK = 0.155;
const HAMSTER_WHEEL = { radius: 0.178, deep: 0.17, at: [-0.18, 0.18], y: DECK + 0.195, rungs: 14 };
const HAMSTER = 1.12;
const WAGON = { x: 0.155, length: 0.37 };
const ENGINE = 0.42;
const TOUCHING = { x: WAGON.x + WAGON.length / 2 + MAGNET * 2 + ENGINE / 2, z: TRACK.z };
/** A magnet that isn't quite near enough. */
const SHORT = 0.055;
const HOME_X = 0.94;
const WRONG = HAMSTERS.x - HAMSTERS.length / 2 - MAGNET * 2 - ENGINE / 2;
const TREES = { apart: 0.78, count: 4, z: -0.2 };
const FULL_SPIN = 7;
const JURY = [-0.085, 0.085];

/** Seconds after the new engine has been put down behind the train. */
const PUSHED = { leans: 0.05, click: 0.62 };
/** Seconds after the click until each hamster has run out, and until the lamps of the hall are back. */
const SLEEPS = { first: 0.95, next: 0.6 };
export const LAMPS_BACK_AFTER = 2.4;
const OVER = 4;
/** Seconds after it has been put down at the wrong end. */
const REPELLED = { trembles: 0.45, flies: 0.75, over: 1.35 };

const flat = { tilt: Math.PI / 2 };
type Side = -1 | 1;

const wheelShape = (color: string) => new Workbench("train wheel").add("paint", put(lathed(WHEEL.radius, WHEEL.radius, 0.034, 26, 0.008), 0, 0, 0, flat), color, 0.4).add("paint", put(lathed(0.018, 0.018, 0.044, 16, 0.004), 0, 0, 0, flat), PAINT.cream, 0).add("paint", put(board(0.022, 0.022, 0.038, 0.004), 0.036, 0, 0), PAINT.cream, 0).glue();
/** A round magnet at one end of a car. Red never takes red. */
function addMagnet(bench: Workbench, length: number, side: Side, color: string): void {
  const x = side * (length / 2 + MAGNET / 2);
  bench.add("gloss", put(lathed(0.05, 0.05, MAGNET, 26, 0.007), x, 0.115, 0, { lean: Math.PI / 2 }), color).add("gold", put(lathed(0.022, 0.022, MAGNET + 0.006, 18, 0.004), x, 0.115, 0, { lean: Math.PI / 2 }), "#c9c4bb");
}
function hamsterCar(): Promise<THREE.Group> {
  const { length } = HAMSTERS;
  const bench = new Workbench("hamster car").add("paint", put(board(length, 0.06, 0.23, 0.024), 0, DECK - 0.03, 0), PAINT.orange, 0.5);
  for (const x of HAMSTER_WHEEL.at) bench.add("paint", put(board(0.04, HAMSTER_WHEEL.y - DECK + 0.04, 0.024, 0.01), x, (HAMSTER_WHEEL.y + DECK) / 2, -HAMSTER_WHEEL.deep / 2 - 0.022), PAINT.navy, 0.5);
  addMagnet(bench, length, -1, PAINT.red);
  return bench.glue();
}
function hamsterWheel(i: number): Promise<THREE.Group> {
  const color = [PAINT.yellow, PAINT.green][i]!;
  const { radius, deep, rungs } = HAMSTER_WHEEL;
  const bench = new Workbench(`hamster wheel ${i}`);
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.TorusGeometry(radius, 0.013, 8, 40)), 0, 0, (side * deep) / 2), color);
  for (let k = 0; k < rungs; k++) bench.add("paint", put(board(0.045, 0.011, deep, 0.004), 0, radius, 0).rotateZ((k / rungs) * Math.PI * 2), k % 2 ? PAINT.cream : color, 0.5);
  for (let k = 0; k < 2; k++) bench.add("paint", put(board(radius * 2, 0.02, 0.012, 0.004), 0, 0, -deep / 2 - 0.004, { lean: (k / 2) * Math.PI }), color, 0.5);
  return bench.add("paint", put(lathed(0.026, 0.026, 0.026, 20), 0, 0, -deep / 2 - 0.01, flat), PAINT.navy, 0.4).glue();
}
function wagonShape(): Promise<THREE.Group> {
  const { length } = WAGON;
  const bench = new Workbench("wagon of people").add("paint", put(board(length, 0.05, 0.23, 0.02), 0, DECK - 0.035, 0), PAINT.teal, 0.5);
  for (const side of [-1, 1]) bench.add("paint", put(board(length, 0.1, 0.03, 0.014), 0, DECK + 0.035, side * 0.1), PAINT.teal, 0.5).add("paint", put(board(0.03, 0.1, 0.22, 0.014), side * (length / 2 - 0.015), DECK + 0.035, 0), PAINT.teal, 0.5);
  addMagnet(bench, length, 1, PAINT.blue);
  // What holds the two cars together already.
  return bench.add("wood", put(board(0.1, 0.026, 0.05, 0.01), -length / 2 - 0.02, 0.115, 0)).glue();
}
/** A pig who hardly eats. She looks at whoever is there. */
function pigEngine(): Promise<THREE.Group> {
  const bench = new Workbench("pig engine").add("paint", put(board(ENGINE, 0.06, 0.23, 0.024), 0, DECK - 0.03, 0), PAINT.blue, 0.5);
  bench.add("paint", put(board(0.12, 0.17, 0.2, 0.03), 0.14, DECK + 0.08, 0), PAINT.blue, 0.5).add("paint", put(lathed(0.032, 0.022, 0.09, 20, 0.008), 0.14, DECK + 0.2, 0), PAINT.yellow, 0.4);
  const gold = "#f6bd45";
  const at = [-0.055, DECK + 0.115, 0.01] as const;
  bench.add("gloss", put(plain(new THREE.SphereGeometry(1, 28, 20).scale(0.135, 0.12, 0.115)), ...at), gold);
  face(bench, "gloss", { at, width: 0.23, front: eggFront(0.135, 0.12, 0.115), eyes: 0.02 });
  bench.add("gloss", put(lathed(0.034, 0.038, 0.034, 22, 0.01), at[0], at[1] - 0.022, 0.128, flat), "#ffd37a");
  for (const side of [-1, 1]) {
    bench.add("gloss", put(plain(new THREE.SphereGeometry(0.0065, 10, 8)), at[0] + side * 0.013, at[1] - 0.022, 0.147), "#8a5418");
    bench.add("gloss", put(plain(new THREE.ConeGeometry(0.034, 0.06, 18)), at[0] + side * 0.08, at[1] + 0.105, 0.01, { lean: -side * 0.45 }), "#ffd37a");
  }
  bench.add("matt", put(board(0.06, 0.008, 0.014, 0.003), at[0], at[1] + 0.12, -0.005), "#8a5418");
  addMagnet(bench, ENGINE, -1, PAINT.red);
  return bench.glue();
}
function lineShape(): Promise<THREE.Group> {
  const { half, z, top, gauge } = TRACK;
  const bench = new Workbench("magnet line").add("felt", put(board(half * 2, 0.014, 0.56, 0.006), 0, 0.007, 0), "#8cc27a");
  for (const side of [-1, 1]) bench.add("paint", put(board(half * 2, 0.02, 0.022, 0.007), 0, top - 0.01, z + (side * gauge) / 2), PAINT.navy, 0.4);
  return bench.glue();
}
/** Its foot is the origin. */
function treeShape(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`toy tree ${i}`).add("wood", put(lathed(0.026, 0.034, 0.16, 14, 0.008), 0, 0.08, 0));
  if (i % 2) return bench.add("felt", put(plain(new THREE.SphereGeometry(0.115, 20, 14).scale(1, 1.12, 0.85)), 0, 0.25, 0), "#6fae5e").glue();
  for (const [y, wide] of [[0.17, 0.12], [0.27, 0.092], [0.36, 0.062]] as const) bench.add("felt", put(plain(new THREE.ConeGeometry(wide, 0.14, 22)), 0, y, 0), "#4f9a63");
  return bench.glue();
}

interface Pieces {
  line: THREE.Group;
  hamsterCar: THREE.Group;
  wagon: THREE.Group;
  engine: THREE.Group;
  hamsterWheels: THREE.Group[];
  hamsters: Hamster[];
  trees: THREE.Group[];
  wheel: THREE.Group;
  jury: Jury;
}

/** A train on the spot, with the line going by under it. Two hamsters run it, and somebody pushes a new engine up behind while it goes. */
export class MagnetTrain extends Machine {
  /** Seconds since the new engine clicked on. Null: the hamsters are still running. */
  since: number | null = null;
  private readonly pieces: Pieces;
  private readonly wheels: THREE.Object3D[] = [];
  private readonly sleepers: THREE.InstancedMesh;
  private readonly grip: Grip;
  private readonly behind: Socket;
  /** Where the engine was put down, and for how long it has been there. */
  private placed: { at: "behind" | "front"; since: number } | null = null;
  private travelled = 0;
  private time = 0;
  private isOpen = false;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<MagnetTrain> {
    const [line, car, wagon, engine, hamsterWheels, hamsters, trees, wheel, sleeper, jury] = await Promise.all([
      lineShape(), hamsterCar(), wagonShape(), pigEngine(), Promise.all([hamsterWheel(0), hamsterWheel(1)]), Promise.all([Hamster.load(0), Hamster.load(0.37)]),
      Promise.all(Array.from({ length: TREES.count }, (_, i) => treeShape(i))), wheelShape(PAINT.red),
      new Workbench("sleeper").add("wood", board(0.075, 0.022, 0.25, 0.008)).glue(), Jury.load(JURY.map((x) => new THREE.Vector3(x, DECK - 0.02, 0)), isCalm, 0.25),
    ]);
    return new MagnetTrain(sounds, isCalm, { line, hamsterCar: car, wagon, engine, hamsterWheels, hamsters, trees, wheel, jury }, sleeper.children[0] as THREE.Mesh);
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, pieces: Pieces, { geometry, material }: THREE.Mesh) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.pieces = pieces;
    this.group.add(pieces.line);
    this.sleepers = new THREE.InstancedMesh(geometry, material, TRACK.sleepers);
    this.sleepers.frustumCulled = false;
    this.sleepers.castShadow = this.sleepers.receiveShadow = true;
    markMoving(this.sleepers);
    this.group.add(this.sleepers);
    for (const tree of pieces.trees) this.moving(tree);
    this.moving(pieces.hamsterCar, HAMSTERS.x, 0, TRACK.z);
    this.moving(pieces.wagon.add(pieces.jury.group), WAGON.x, 0, TRACK.z);
    this.moving(pieces.engine, HOME_X, 0, TRACK.z);
    for (const [car, at] of [[pieces.hamsterCar, 0.27], [pieces.wagon, 0.115], [pieces.engine, 0.135]] as const) for (const x of [-at, at]) for (const side of [-1, 1]) {
      const wheel = pieces.wheel.clone();
      wheel.position.set(x, WHEEL.y, (side * TRACK.gauge) / 2);
      wheel.userData["car"] = car;
      car.add(wheel);
      this.wheels.push(wheel);
    }
    for (const [i, wheel] of pieces.hamsterWheels.entries()) {
      const x = HAMSTER_WHEEL.at[i]!;
      wheel.position.set(x, HAMSTER_WHEEL.y, 0);
      const { object } = pieces.hamsters[i]!;
      object.position.set(x, HAMSTER_WHEEL.y - HAMSTER_WHEEL.radius + 0.008, 0.01);
      // They run the way the train goes.
      object.scale.set(-HAMSTER, HAMSTER, HAMSTER);
      pieces.hamsterCar.add(wheel, object);
    }
    const place = (id: string, x: number): Socket => ({ id, on: this.group, at: new THREE.Vector3(x, 0, TRACK.z), snapsWithin: 0.07, accepts: () => this.isOpen && this.since === null });
    this.behind = place("behind", TOUCHING.x + SHORT);
    this.sockets.push(this.behind, place("front", WRONG - SHORT));
    this.grip = {
      id: "engine", on: this.group, object: pieces.engine, radius: 0.22, enabled: false, verb: "carry", mass: 1.6, sockets: this.sockets,
      onDrop: (socket) => {
        if (!socket) return;
        this.grip.enabled = false;
        this.placed = { at: socket.id === "behind" ? "behind" : "front", since: 0 };
        this.sounds.impact(1.2, 2.4);
      },
    };
    this.grips.push(this.grip);
    this.goBy(0);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = this.grip.enabled = true;
  }
  get next(): Task | null {
    return this.grip.enabled ? { do: "carry", grip: this.grip, to: this.behind } : null;
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= OVER;
  }
  applaud(): void {
    this.pieces.jury.clap();
  }
  /** All of it done, without a sound. */
  finish(): void {
    const { engine, hamsters } = this.pieces;
    this.since = OVER;
    this.placed = null;
    this.grip.enabled = this.pieces.jury.isPuzzled = false;
    this.stop(engine);
    this.group.attach(engine);
    engine.position.set(TOUCHING.x, 0, TOUCHING.z);
    engine.quaternion.identity();
    for (const hamster of hamsters) hamster.sleep();
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.goBy(dt);
    if (this.placed?.at === "behind") this.pull(this.placed, dt);
    else if (this.placed) this.repel(this.placed, dt);
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.run((moment) => before !== null && before < moment && this.since! >= moment, dt);
    this.jolt();
    const { jury, engine } = this.pieces;
    jury.watching = this.since !== null && this.since > 0.7 && this.since < OVER ? new THREE.Vector3(HAMSTERS.x - WAGON.x, HAMSTER_WHEEL.y, 0.1) : this.since === null && Math.abs(engine.position.x - HOME_X) > 0.05 ? engine.position.clone().sub(this.pieces.wagon.position) : null;
    jury.update(dt);
  }
  /** The line never stops, whatever happens on it. */
  private goBy(dt: number): void {
    this.travelled += SPEED * dt;
    const { half, sleepers } = TRACK;
    const apart = (half * 2) / sleepers;
    const matrix = new THREE.Matrix4();
    /** Small at either end, so that nothing comes out of nowhere. */
    const size = (x: number) => smoothstep(0, 0.12, half - Math.abs(x));
    for (let i = 0; i < sleepers; i++) {
      const x = ((i * apart + this.travelled) % (half * 2)) - half;
      this.sleepers.setMatrixAt(i, matrix.makeScale(size(x), 1, 1).setPosition(x, 0.022, TRACK.z));
    }
    this.sleepers.instanceMatrix.needsUpdate = true;
    const round = TREES.apart * TREES.count;
    for (const [i, tree] of this.pieces.trees.entries()) {
      const x = ((i * TREES.apart + this.travelled) % round) - round / 2;
      const tall = size(x);
      tree.visible = Math.abs(x) < half;
      tree.position.set(x, 0.012, TREES.z);
      tree.scale.setScalar(Math.max(1e-3, tall));
    }
    for (const wheel of this.wheels) {
      const car = wheel.userData["car"] as THREE.Object3D;
      if (car.position.y < 0.01) wheel.rotation.z += (SPEED / WHEEL.radius) * dt;
    }
  }
  /** It stops a finger short, everybody leans, and then the magnets do what they do. */
  private pull(placed: NonNullable<MagnetTrain["placed"]>, dt: number): void {
    const before = placed.since;
    placed.since += dt;
    const { jury, engine } = this.pieces;
    jury.isPuzzled = placed.since > PUSHED.leans;
    if (before === 0) this.sounds.creak(PUSHED.click);
    const near = smoothstep(PUSHED.click - 0.1, PUSHED.click, placed.since);
    engine.position.x = TOUCHING.x + SHORT * (1 - near ** 2);
    if (placed.since < PUSHED.click) return;
    this.placed = null;
    this.since = 0;
    jury.isPuzzled = false;
    jury.jump();
    this.sounds.impact(2.2, 6, "brass");
    this.sounds.thump();
  }
  /** It trembles for a while, and then it wants to be anywhere else. Every time. */
  private repel(placed: NonNullable<MagnetTrain["placed"]>, dt: number): void {
    const before = placed.since;
    placed.since += dt;
    const { since } = placed;
    const { trembles, flies, over } = REPELLED;
    const { engine, jury } = this.pieces;
    jury.isPuzzled = since > 0.1;
    if (before === 0) this.sounds.rattle(12, flies, "wood");
    const back = smoothstep(trembles, flies, since);
    if (since < flies) {
      engine.position.x = WRONG - SHORT + Math.sin(since * 34) * 0.007 * this.sway * smoothstep(0, trembles, since) - back * 0.05;
      return;
    }
    if (before < flies) {
      this.sounds.boing(1, 0.9);
      this.send(engine, new THREE.Vector3(HOME_X, 0, TRACK.z), { seconds: over - flies, hop: 0.62, then: () => this.sounds.impact(1.4, 4) });
    }
    if (since < over + 0.1) return;
    this.placed = null;
    this.grip.enabled = this.isOpen;
    jury.isPuzzled = false;
  }
  /** One after another they run out, and lie down where they are. */
  private run(at: (moment: number) => boolean, dt: number): void {
    const { hamsterWheels, hamsters } = this.pieces;
    for (const [i, hamster] of hamsters.entries()) {
      const stopsAt = SLEEPS.first + i * SLEEPS.next;
      const pace = this.since === null ? 1 : 1 - smoothstep(0.2, stopsAt, this.since);
      hamsterWheels[i]!.rotation.z += FULL_SPIN * pace * dt;
      hamster.pace = Math.max(0.35, pace);
      if (at(stopsAt)) {
        hamster.sleep();
        this.sounds.impact(0.1, 1.6, "felt", -0.3);
      }
      hamster.update(dt);
    }
    if (at(LAMPS_BACK_AFTER)) this.sounds.bell(0.5);
  }
  /** What is on wheels never stands quite still, and the click goes through all of it. */
  private jolt(): void {
    const { hamsterCar: car, wagon, engine } = this.pieces;
    const since = this.since ?? 9;
    const push = Math.exp(-since * 7) * Math.sin(since * 26) * 0.02 * this.sway;
    const isOn = this.since !== null;
    for (const [i, [one, x]] of ([[car, HAMSTERS.x], [wagon, WAGON.x], [engine, TOUCHING.x]] as const).entries()) {
      if (one === engine && !isOn) continue;
      one.position.set(x - push, Math.abs(Math.sin(this.time * 9 + i * 1.3)) * 0.0035 * this.sway, TRACK.z);
      one.rotation.z = push * 0.8;
    }
  }
  override dispose(): void {
    super.dispose();
    this.sleepers.dispose();
    this.pieces.jury.dispose();
  }
}
