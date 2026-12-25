import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { board, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Hatch } from "./hatch.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });

const DAYS = ["SATURDAY", "SUNDAY", "MONDAY"] as const;
const BANK = new THREE.Vector3(-0.2, 0, -0.02);
/** Where the red ball hangs, and how far down it comes. */
const CORD = { x: 0.56, z: 0.02, from: 0.84, ball: 0.56, pull: 0.26 };
/** How far the blind follows the hand, before it goes up by itself. */
const BY_HAND = 0.55;
/** Seconds that a day is shown, before the blind comes down again. */
const SHOWN = [1.9, 2.7];
const COIN = { at: new THREE.Vector3(0.82, 0.325, 0.06), radius: 0.15, thick: 0.03 };
/** The slice that is gone, as angles: 16.4 cents of a dollar. */
const SLICE = { from: 0.27, wide: 0.164 * Math.PI * 2 };
/** In front of whoever it belongs to, on its round side. */
const SLICE_LIES = { at: new THREE.Vector3(1.04, 0.158, 0.13), turn: turned(-0.12, 0, -Math.PI * 0.75) };
const SAVER = new THREE.Vector3(1.05, 0, -0.03);
const STAND = { width: 0.34, height: 0.165, depth: 0.12 };
/** On a stick behind the coin, over everybody's head. */
const PRICE = new THREE.Vector3(0.88, 0.56, 0);
const PAPER = { out: 0.35, size: [0.5, 0.25] as const, from: new THREE.Vector3(BANK.x, 0.3, -0.26), at: new THREE.Vector3(BANK.x, 0.13, 0.22), turn: turned(-0.22) };
/** What happens on the Monday, in seconds. */
const MONDAY = { mends: 0.8, whole: 1.35, over: 3 };

/** A round of the coin between two angles, facing +z, with its middle at the origin. */
function piece(from: number, wide: number): Workbench {
  const { radius, thick } = COIN;
  const shape = (r: number) => new THREE.Shape().moveTo(0, 0).absarc(0, 0, r, from, from + wide, false).lineTo(0, 0) as THREE.Shape;
  const ring = new THREE.TorusGeometry(radius * 0.84, 0.006, 6, 60, wide).rotateZ(from);
  return new Workbench(`coin ${from}`).add("paint", put(cutOut(shape(radius), thick, 0.005), 0, 0, -thick / 2), PAINT.yellow, 0.2).add("matt", put(plain(ring), 0, 0, thick / 2), "#b9791c");
}
async function brokenDollar(): Promise<{ coin: THREE.Group; slice: THREE.Group }> {
  const front = COIN.thick / 2 + 0.002;
  const coin = piece(SLICE.from + SLICE.wide, Math.PI * 2 - SLICE.wide);
  // The figure one, cut out of paper.
  coin.add("matt", put(board(0.03, 0.14, 0.008, 0.003), -0.03, 0, front), "#8a4a1c").add("matt", put(board(0.055, 0.026, 0.008, 0.003), -0.052, 0.054, front, { lean: 0.65 }), "#8a4a1c").add("matt", put(board(0.09, 0.026, 0.008, 0.003), -0.03, -0.062, front), "#8a4a1c");
  const [whole, slice] = await Promise.all([coin.glue(), piece(SLICE.from, SLICE.wide).glue()]);
  return { coin: whole, slice };
}

/** A small round person, standing on y = 0 and looking along +z. */
function person(coat: string, hat: string | null): Promise<THREE.Group> {
  const bench = new Workbench(`person ${coat}`);
  bench.add("paint", put(lathed(0.045, 0.098, 0.24, 28, 0.012), 0, 0.12, 0), coat, 0.6).add("wood", put(plain(new THREE.SphereGeometry(0.084, 26, 18)), 0, 0.31, 0), "#ffe2bd");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.015, 12, 8).scale(1, 1.25, 0.5)), side * 0.032, 0.318, 0.077), "#17120f");
  if (hat) bench.add("felt", put(plain(new THREE.SphereGeometry(0.088, 22, 8, 0, Math.PI * 2, 0, Math.PI * 0.42)), 0, 0.325, -0.006), hat).add("felt", put(plain(new THREE.SphereGeometry(0.018, 12, 8)), 0, 0.42, -0.006), PAINT.cream);
  return bench.glue();
}

async function house(): Promise<THREE.Group> {
  const bench = new Workbench("bank house");
  // Two columns and a gable, so that anybody knows it for a bank.
  for (const side of [-1, 1]) {
    const x = side * 0.53;
    bench.add("paint", put(lathed(0.045, 0.052, 0.6, 24, 0.006), x, 0.5, -0.05), PAINT.cream, 0.5);
    for (const y of [0.2, 0.8]) bench.add("paint", put(board(0.14, 0.04, 0.12, 0.008), x, y, -0.05), PAINT.cream, 0.5);
  }
  const gable = new THREE.Shape().moveTo(-0.7, 0).lineTo(0.7, 0).lineTo(0, 0.27).lineTo(-0.7, 0);
  bench.add("paint", put(cutOut(gable, 0.05, 0.008), 0, 0.92, -0.13), PAINT.cream, 0.6);
  // An arm for the cord to hang from, and a groove that shows how far it comes.
  const x = CORD.x - BANK.x;
  bench.add("wood", put(board(0.2, 0.03, 0.03, 0.006), x - 0.08, CORD.from + 0.012, CORD.z - BANK.z));
  bench.add("paint", put(board(0.075, CORD.pull + 0.13, 0.018, 0.008), x, CORD.ball - CORD.pull / 2, -0.06), PAINT.cream, 0.5).add("matt", put(board(0.022, CORD.pull + 0.05, 0.006, 0.002), x, CORD.ball - CORD.pull / 2, -0.049), "#5b3c28");
  bench.add("wood", put(board(0.16, 0.025, 0.025, 0.005), x - 0.09, CORD.ball - CORD.pull / 2, -0.075));
  return bench.glue();
}
/** What is behind the blind on each day besides the clerk: a card, a mop, and a picture on the wall. */
async function rooms(): Promise<Record<"saturday" | "sunday" | "monday", THREE.Group>> {
  const [saturday, sunday, monday] = [new Workbench("saturday"), new Workbench("sunday"), new Workbench("monday")];
  saturday.add("card", put(board(0.5, 0.2, 0.01, 0.003), 0, 0.33, -0.26, { tilt: -0.12 }));
  sunday.add("wood", put(lathed(0.011, 0.011, 0.36, 12, 0.003), 0.2, 0.4, -0.25, { lean: -0.22 }), "#d9a66c").add("knit", put(plain(new THREE.SphereGeometry(0.055, 16, 10).scale(1.3, 0.8, 0.8)), 0.155, 0.24, -0.24), "#ded6c4");
  sunday.add("paint", put(lathed(0.062, 0.045, 0.1, 22, 0.006), 0.02, 0.27, -0.24), PAINT.blue, 0.5);
  monday.add("wood", put(board(0.13, 0.1, 0.012, 0.004), 0.22, 0.44, -0.326)).add("matt", put(board(0.1, 0.07, 0.012, 0.002), 0.22, 0.44, -0.322), PAINT.teal);
  return { saturday: await saturday.glue(), sunday: await sunday.glue(), monday: await monday.glue() };
}

/** A bank with its blind down. It can be pulled up on any day, and only on the Monday does it stay up. */
export class WeekendBank extends Machine {
  /** How many days have been looked at. */
  daysSeen = 0;
  isOver = false;
  private readonly hatch: Hatch;
  private readonly rooms: THREE.Object3D[];
  private readonly clerk: THREE.Object3D;
  private readonly saver: THREE.Object3D;
  private readonly coin: THREE.Object3D;
  private readonly slice: THREE.Object3D;
  private readonly paper: Label;
  private readonly price: Label;
  private readonly labels: Label[] = [];
  private readonly cord: THREE.Object3D;
  /** Seconds since the blind went up. */
  private since = 0;
  private isShowing = false;
  private isTurningPage = false;
  private isReady = false;
  private rose = 0;

  static async load(sounds: MachineSounds): Promise<WeekendBank> {
    const stand = new Workbench("coin stand").add("paint", put(board(STAND.width, STAND.height, STAND.depth, 0.012), COIN.at.x, STAND.height / 2, COIN.at.z), PAINT.navy, 0.6).add("wood", put(board(0.022, PRICE.y, 0.014, 0.004), PRICE.x, PRICE.y / 2, PRICE.z - 0.008)).add("card", put(board(0.436, 0.124, 0.012, 0.003), PRICE.x, PRICE.y, PRICE.z));
    const ball = new Workbench("cord ball").add("paint", plain(new THREE.SphereGeometry(0.058, 24, 16)), PAINT.red, 0.5).add("paint", put(lathed(0.026, 0.036, 0.024, 20, 0.005), 0, 0.062, 0), PAINT.cream, 0.3);
    const string = new Workbench("cord").add("knit", put(lathed(0.0075, 0.0075, 1, 10, 0.002), 0, -0.5, 0), PAINT.red);
    const mug = new Workbench("mug").add("gloss", put(lathed(0.034, 0.03, 0.06, 20, 0.005), 0, 0, 0), PAINT.red).add("gloss", put(plain(new THREE.TorusGeometry(0.02, 0.006, 8, 16)), 0.036, 0, 0), PAINT.red);
    const [hatch, front, dollar, footing, handle, line, clerk, tea, saver, days] = await Promise.all([
      Hatch.load(sounds, PAINT.green, dayOf(0)), house(), brokenDollar(), stand.glue(), ball.glue(), string.glue(), person(PAINT.navy, null), mug.glue(), person(PAINT.red, PAINT.blue), rooms(),
    ]);
    tea.position.set(0.11, 0.17, 0.05);
    clerk.add(tea);
    return new WeekendBank(sounds, hatch, { front, coin: dollar.coin, slice: dollar.slice, footing, handle, line, clerk, saver, ...days });
  }
  private constructor(sounds: MachineSounds, hatch: Hatch, parts: Record<"front" | "coin" | "slice" | "footing" | "handle" | "line" | "clerk" | "saver" | "saturday" | "sunday" | "monday", THREE.Group>) {
    super(sounds);
    this.hatch = hatch;
    hatch.gaze = null;
    hatch.lift(0);
    hatch.group.position.copy(BANK);
    const name = this.label([hand("BANK", 130)], 0.42, 0.13, { background: PAINT.cream, ink: "#2f4a80" }, 0.12);
    name.mesh.position.set(0, 1.0, -0.078);
    hatch.group.add(parts.front, name.mesh, parts.saturday, parts.sunday, parts.monday, parts.clerk);
    const card = this.label([hand("NOBODY'S HERE", 88)], 0.48, 0.18, { background: "#f6ecd2", ink: "#3a2a1c" }, 0.2);
    card.mesh.position.set(0, 0.33, -0.252);
    card.mesh.rotation.x = -0.12;
    parts.saturday.add(card.mesh);
    // The wall behind the clerk, with the light on.
    const wall = this.label([], 0.7, 0.42, { background: "#ffdc94", ink: "#3a2a1c" }, 0.75);
    wall.mesh.position.set(0, 0.4, -0.334);
    parts.monday.add(wall.mesh);
    this.rooms = [parts.saturday, parts.sunday, parts.monday];
    this.clerk = parts.clerk;
    this.group.add(hatch.group, parts.footing);
    this.coin = this.moving(parts.coin, ...COIN.at.toArray());
    this.slice = this.moving(parts.slice, ...SLICE_LIES.at.toArray());
    this.slice.quaternion.copy(SLICE_LIES.turn);
    this.saver = this.moving(parts.saver, ...SAVER.toArray());
    this.saver.rotation.y = -0.75;

    this.price = this.label([hand("83.6 CENTS", 100)], 0.42, 0.11, { background: "#f6ecd2", ink: "#a8322a" }, 0.16);
    this.price.mesh.position.set(PRICE.x, PRICE.y, PRICE.z + 0.008);
    this.group.add(this.price.mesh);
    this.paper = this.label([hand("EVERYBODY GETS", 62), hand("THEIR MONEY BACK", 62)], ...PAPER.size, { background: "#fbf4dc", ink: "#3a2a1c", border: "#3a2a1c" }, 0.16);
    this.moving(this.paper.mesh, ...PAPER.from.toArray()).visible = false;

    this.cord = this.moving(parts.line, CORD.x, CORD.from, CORD.z);
    const grip: Grip = {
      id: "cord", on: this.group, object: this.moving(parts.handle), radius: 0.09, enabled: false, verb: "pull", springsBack: true,
      path: (t) => new THREE.Vector3(CORD.x, CORD.ball - CORD.pull * t, CORD.z),
      onMove: (t) => {
        if (!this.isShowing) this.hatch.lift(t * BY_HAND);
      },
      onDone: () => this.show(),
    };
    this.grips.push(grip);
    this.showRoom(0);
  }
  private label(...made: ConstructorParameters<typeof Label>): Label {
    const label = new Label(...made);
    this.labels.push(label);
    return label;
  }

  /** The cord can be pulled. */
  open(): void {
    this.isReady = true;
  }
  /** The blind is up, it is light, and the dollar is whole. */
  finish(): void {
    this.daysSeen = DAYS.length;
    this.isShowing = this.isOver = true;
    this.isTurningPage = false;
    this.since = MONDAY.over;
    this.rose = 1;
    this.showRoom(2);
    this.hatch.say(dayOf(2));
    this.hatch.open(0.01);
    this.stop(this.slice);
    this.slice.position.copy(COIN.at);
    this.slice.quaternion.identity();
    this.price.write(WHOLE);
    this.grips[0]!.enabled = false;
  }
  /** The blind flies up, on whatever day it is. */
  private show(): void {
    this.daysSeen++;
    this.isShowing = true;
    this.since = 0;
    this.hatch.open(0.16);
  }
  private showRoom(day: number): void {
    for (const [i, room] of this.rooms.entries()) room.visible = i === day;
    this.clerk.visible = day === 2;
  }

  override update(dt: number): void {
    super.update(dt);
    this.hatch.update(dt);
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.isShowing && !this.isOver) this.passTime(at);
    if (this.isTurningPage && this.hatch.isShut) {
      this.isTurningPage = false;
      this.isShowing = false;
      // Whoever lifts the blind a little can see what is coming.
      this.showRoom(this.daysSeen);
      this.hatch.say(dayOf(this.daysSeen));
    }
    const [grip] = this.grips;
    grip!.enabled = this.isReady && !this.isShowing;
    const { cord } = this;
    cord.scale.y = CORD.from - grip!.object.position.y - 0.05;
    this.rose = approach(this.rose, this.daysSeen === DAYS.length ? 1 : 0, 5, dt);
    this.clerk.position.set(-0.05, 0.02 + 0.13 * this.rose, -0.25);
    const isMonday = this.daysSeen === DAYS.length;
    this.saver.position.y = isMonday ? Math.abs(Math.sin(smoothstep(MONDAY.whole, MONDAY.whole + 0.8, this.since) * Math.PI * 2)) * 0.05 : 0;
    // It snaps together, so it swells for a moment.
    const swell = isMonday ? 1 + 0.18 * Math.sin(clamp((this.since - MONDAY.whole) / 0.4, 0, 1) * Math.PI) : 1;
    for (const part of [this.coin, this.slice]) part.scale.setScalar(swell);
  }
  private passTime(at: (moment: number) => boolean): void {
    const { hatch, daysSeen } = this;
    if (daysSeen === 2 && at(PAPER.out)) {
      this.paper.mesh.visible = true;
      this.send(this.paper.mesh, PAPER.at, { seconds: 0.75, hop: 0.05, turn: PAPER.turn, then: () => this.sounds.impact(0.05, 2, "box") });
    }
    const shown = SHOWN[daysSeen - 1];
    if (shown !== undefined) {
      if (!at(shown)) return;
      this.isTurningPage = true;
      hatch.close(0.32);
      return;
    }
    if (at(MONDAY.mends)) this.send(this.slice, COIN.at, { seconds: MONDAY.whole - MONDAY.mends, hop: 0.12, then: () => this.sounds.tock(4) });
    if (at(MONDAY.whole)) this.price.write(WHOLE);
    if (at(MONDAY.over)) this.isOver = true;
  }
  override dispose(): void {
    super.dispose();
    this.hatch.dispose();
    for (const label of this.labels) label.dispose();
  }
}
const dayOf = (day: number) => [hand(DAYS[day]!, 120)];
const WHOLE = [{ ...hand("ONE DOLLAR", 100), color: "#2f6b3a" }];
