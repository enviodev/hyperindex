import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { glowing, scrapGlows, shine } from "../../ride/sights/glow.ts";
import { board, cord, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Hamster } from "./hamster.ts";
import { Jury } from "./jury.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Everything stands in one row, in front of whoever looks on. */
const ROW = 0.04;
const MAGNET = { long: 0.03, y: 0.13 };
const BOX = { x: -0.45, long: 0.72, high: 0.12 };
const WHEEL = { radius: 0.178, deep: 0.17, at: [-0.18, 0.18], y: BOX.high + 0.195, rungs: 14 };
const HAMSTER = 1.12;
const LAMP = { x: 0.14, foot: 0.15 };
const BATTERY = { long: 0.4, radius: 0.13 };
const TOUCHING = LAMP.x + LAMP.foot + MAGNET.long * 2 + BATTERY.long / 2;
/** A magnet that isn't quite near enough. */
const SHORT = 0.055;
const HOME_X = 0.94;
const WRONG = BOX.x - BOX.long / 2 - MAGNET.long * 2 - BATTERY.long / 2;
const FULL_SPIN = 7;
const JURY = [0.38, 0.6];
/** Where each hamster lies down, before the box. */
const BEDS = [-0.68, -0.27].map((x) => new THREE.Vector3(x, 0.012, 0.33));

/** Seconds after the battery has been put down beside the lamp. */
const PUSHED = { leans: 0.05, click: 0.62 };
/** Seconds after the click until each hamster steps out, how long that takes, and until the lamps of the hall are back. */
const STEPS_OUT = { first: 0.75, next: 0.55, takes: 0.5 };
export const LAMPS_BACK_AFTER = 2.4;
const OVER = 4;
/** Seconds after it has been put down at the wrong end. */
const REPELLED = { trembles: 0.45, flies: 0.75, over: 1.35 };

const flat = { tilt: Math.PI / 2 };
const across = { lean: Math.PI / 2 };
/** Round, at a place on the row. Red never takes red. */
const addMagnet = (bench: Workbench, x: number, color: string) => bench.add("gloss", put(lathed(0.05, 0.05, MAGNET.long, 26, 0.007), x, MAGNET.y, 0, across), color).add("gold", put(lathed(0.022, 0.022, MAGNET.long + 0.006, 18, 0.004), x, MAGNET.y, 0, across), "#c9c4bb");
function tableShape(): Promise<THREE.Group> {
  const bench = new Workbench("cloth under a lamp").add("felt", put(board(2.3, 0.012, 0.62, 0.005), 0, 0.006, 0.06), "#8cc27a");
  // What the hamsters make goes to the lamp in this.
  bench.add("gloss", cord([[BOX.x + BOX.long / 2 - 0.02, 0.06, ROW], [BOX.x + BOX.long / 2 + 0.06, 0.03, ROW + 0.07], [LAMP.x - LAMP.foot - 0.02, 0.03, ROW + 0.05], [LAMP.x - LAMP.foot + 0.02, 0.04, ROW]], 0.017, 16), "#5a3f63");
  return bench.glue();
}
function boxShape(): Promise<THREE.Group> {
  const { long, high } = BOX;
  const bench = new Workbench("box with two hamster wheels").add("paint", put(board(long, high, 0.26, 0.03), 0, high / 2, 0), PAINT.orange, 0.5);
  for (const x of WHEEL.at) bench.add("paint", put(board(0.04, WHEEL.y - high + 0.04, 0.024, 0.01), x, (WHEEL.y + high) / 2, -WHEEL.deep / 2 - 0.022), PAINT.navy, 0.5);
  return addMagnet(bench, -(long + MAGNET.long) / 2, PAINT.red).glue();
}
function hamsterWheel(i: number): Promise<THREE.Group> {
  const color = [PAINT.yellow, PAINT.green][i]!;
  const { radius, deep, rungs } = WHEEL;
  const bench = new Workbench(`hamster wheel ${i}`);
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.TorusGeometry(radius, 0.013, 8, 40)), 0, 0, (side * deep) / 2), color);
  for (let k = 0; k < rungs; k++) bench.add("paint", put(board(0.045, 0.011, deep, 0.004), 0, radius, 0).rotateZ((k / rungs) * Math.PI * 2), k % 2 ? PAINT.cream : color, 0.5);
  for (let k = 0; k < 2; k++) bench.add("paint", put(board(radius * 2, 0.02, 0.012, 0.004), 0, 0, -deep / 2 - 0.004, { lean: (k / 2) * Math.PI }), color, 0.5);
  return bench.add("paint", put(lathed(0.026, 0.026, 0.026, 20), 0, 0, -deep / 2 - 0.01, flat), PAINT.navy, 0.4).glue();
}
async function lampShape(): Promise<THREE.Group> {
  const { foot } = LAMP;
  const bench = new Workbench("table lamp").add("gloss", put(lathed(foot, foot, 0.19, 34, 0.04), 0, 0.095, 0), PAINT.teal).add("gloss", put(lathed(0.026, 0.026, 0.3, 16, 0.006), 0, 0.32, 0), PAINT.cream);
  addMagnet(bench, foot + MAGNET.long / 2, PAINT.blue);
  // Open below, so that the bulb is seen under it.
  bench.add("felt", put(plain(new THREE.CylinderGeometry(0.1, 0.225, 0.2, 30, 1, true)), 0, 0.6, 0), "#ffcf5c").add("felt", put(plain(new THREE.TorusGeometry(0.225, 0.013, 7, 34)), 0, 0.5, 0, flat), "#fff3dc").add("felt", put(lathed(0.1, 0.1, 0.02, 24, 0.005), 0, 0.7, 0), "#fff3dc");
  const bulb = glowing(new THREE.SphereGeometry(0.075, 18, 14).translate(0, 0.49, 0), "#fff0b8");
  shine(bulb, 1.8);
  return (await bench.glue()).add(bulb);
}
/** As fat as a battery can be, and it lies on its side. */
function batteryShape(): Promise<THREE.Group> {
  const { long, radius } = BATTERY;
  const bench = new Workbench("fat battery").add("gloss", put(lathed(radius, radius, long * 0.7, 34, 0.016), long * 0.15, radius, 0, across), PAINT.blue).add("gloss", put(lathed(radius, radius, long * 0.32, 34, 0.016), -long * 0.34, radius, 0, across), PAINT.yellow);
  for (const lean of [0, Math.PI / 2]) bench.add("gloss", put(board(0.1, 0.03, 0.02, 0.008), long * 0.14, radius, radius - 0.002, { lean }), PAINT.cream);
  return addMagnet(bench, -(long + MAGNET.long) / 2, PAINT.red).glue();
}

interface Pieces {
  battery: THREE.Group;
  wheels: THREE.Group[];
  hamsters: Hamster[];
  jury: Jury;
}
/** A lamp that two hamsters keep on, until somebody puts a battery beside it while it shines. It never goes out. */
export class LampThatStaysOn extends Machine {
  /** Seconds since the battery clicked on. Null: the hamsters are still running. */
  since: number | null = null;
  private readonly pieces: Pieces;
  private readonly grip: Grip;
  private readonly beside: Socket;
  /** Where the battery was put down, and for how long it has been there. */
  private placed: { at: "lamp" | "box"; since: number } | null = null;
  private isOpen = false;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<LampThatStaysOn> {
    const [table, box, lamp, battery, wheels, hamsters, jury] = await Promise.all([tableShape(), boxShape(), lampShape(), batteryShape(), Promise.all([hamsterWheel(0), hamsterWheel(1)]), Promise.all([Hamster.load(0), Hamster.load(0.37)]), Jury.load(JURY.map((x) => new THREE.Vector3(x, 0.01, -0.2)), isCalm, 0.38)]);
    box.position.set(BOX.x, 0, ROW);
    lamp.position.set(LAMP.x, 0, ROW);
    return new LampThatStaysOn(sounds, isCalm, [table, box, lamp], { battery, wheels, hamsters, jury });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, standing: THREE.Group[], pieces: Pieces) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.pieces = pieces;
    this.group.add(...standing);
    this.moving(pieces.jury.group);
    this.moving(pieces.battery, HOME_X, 0, ROW);
    for (const [i, x] of WHEEL.at.entries()) {
      this.moving(pieces.wheels[i]!, BOX.x + x, WHEEL.y, ROW);
      this.moving(pieces.hamsters[i]!.object, BOX.x + x, WHEEL.y - WHEEL.radius + 0.008, ROW + 0.01).scale.setScalar(HAMSTER);
    }
    const place = (id: string, x: number): Socket => ({ id, on: this.group, at: new THREE.Vector3(x, 0, ROW), snapsWithin: 0.07, accepts: () => this.isOpen && this.since === null });
    this.beside = place("lamp", TOUCHING + SHORT);
    this.sockets.push(this.beside, place("box", WRONG - SHORT));
    this.grip = {
      id: "battery", on: this.group, object: pieces.battery, radius: 0.22, enabled: false, verb: "carry", mass: 1.6, sockets: this.sockets,
      onDrop: (socket) => {
        if (!socket) return;
        this.grip.enabled = false;
        this.placed = { at: socket.id === "lamp" ? "lamp" : "box", since: 0 };
        this.sounds.impact(1.2, 2.4);
      },
    };
    this.grips.push(this.grip);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = this.grip.enabled = true;
  }
  get next(): Task | null {
    return this.grip.enabled ? { do: "carry", grip: this.grip, to: this.beside } : null;
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= OVER;
  }
  applaud(): void {
    this.pieces.jury.clap();
  }
  /** All of it done, without a sound. */
  finish(): void {
    const { battery, hamsters, jury } = this.pieces;
    this.since = OVER;
    this.placed = null;
    this.grip.enabled = jury.isPuzzled = false;
    for (const [i, { object }] of [{ object: battery }, ...hamsters].entries()) {
      this.stop(object);
      this.group.attach(object);
      object.position.copy(i === 0 ? new THREE.Vector3(TOUCHING, 0, ROW) : BEDS[i - 1]!);
      object.quaternion.identity();
    }
    for (const hamster of hamsters) hamster.sleep();
  }

  override update(dt: number): void {
    super.update(dt);
    if (this.placed?.at === "lamp") this.pull(this.placed, dt);
    else if (this.placed) this.repel(this.placed, dt);
    const before = this.since;
    if (this.since !== null) this.since += dt;
    this.run((moment) => before !== null && before < moment && this.since! >= moment, dt);
    const { jury, battery } = this.pieces;
    jury.watching = this.since !== null && this.since < OVER ? (this.since < STEPS_OUT.first ? new THREE.Vector3(LAMP.x, 0.5, ROW) : new THREE.Vector3(BOX.x, 0.1, 0.3)) : this.since === null && Math.abs(battery.position.x - HOME_X) > 0.05 ? battery.position : null;
    jury.update(dt);
  }
  /** It stops a finger short, everybody leans, and then the magnets do what they do. */
  private pull(placed: NonNullable<LampThatStaysOn["placed"]>, dt: number): void {
    const before = placed.since;
    placed.since += dt;
    const { jury, battery } = this.pieces;
    jury.isPuzzled = placed.since > PUSHED.leans;
    if (before === 0) this.sounds.creak(PUSHED.click);
    const near = smoothstep(PUSHED.click - 0.1, PUSHED.click, placed.since);
    battery.position.x = TOUCHING + SHORT * (1 - near ** 2);
    if (placed.since < PUSHED.click) return;
    this.placed = null;
    this.since = 0;
    jury.isPuzzled = false;
    this.sounds.impact(2.2, 6, "brass");
    this.sounds.thump();
  }
  /** It trembles for a while, and then it wants to be anywhere else. Every time. */
  private repel(placed: NonNullable<LampThatStaysOn["placed"]>, dt: number): void {
    const before = placed.since;
    placed.since += dt;
    const { since } = placed;
    const { trembles, flies, over } = REPELLED;
    const { battery, jury } = this.pieces;
    jury.isPuzzled = since > 0.1;
    if (before === 0) this.sounds.rattle(12, flies, "wood");
    const back = smoothstep(trembles, flies, since);
    if (since < flies) {
      battery.position.x = WRONG - SHORT + Math.sin(since * 34) * 0.007 * this.sway * smoothstep(0, trembles, since) - back * 0.05;
      return;
    }
    if (before < flies) {
      this.sounds.boing(1, 0.9);
      this.send(battery, new THREE.Vector3(HOME_X, 0, ROW), { seconds: over - flies, hop: 0.95, then: () => this.sounds.impact(1.4, 4) });
    }
    if (since < over + 0.1) return;
    this.placed = null;
    this.grip.enabled = this.isOpen;
    jury.isPuzzled = false;
  }
  /** One after another they slow down, step out and lie down. */
  private run(at: (moment: number) => boolean, dt: number): void {
    const { wheels, hamsters, jury } = this.pieces;
    for (const [i, hamster] of hamsters.entries()) {
      const leavesAt = STEPS_OUT.first + i * STEPS_OUT.next;
      const pace = this.since === null ? 1 : 1 - smoothstep(0.1, leavesAt, this.since);
      wheels[i]!.rotation.z -= FULL_SPIN * pace * dt;
      hamster.pace = Math.max(0.35, pace);
      if (at(leavesAt)) this.send(hamster.object, BEDS[i]!, { seconds: STEPS_OUT.takes, hop: 0.12 });
      if (at(leavesAt + STEPS_OUT.takes)) {
        hamster.sleep();
        this.sounds.impact(0.1, 1.6, "felt", -0.3);
        if (i > 0) jury.jump();
      }
      hamster.update(dt);
    }
    if (at(LAMPS_BACK_AFTER)) this.sounds.bell(0.5);
  }
  override dispose(): void {
    super.dispose();
    scrapGlows(this.group);
    this.pieces.jury.dispose();
  }
}
