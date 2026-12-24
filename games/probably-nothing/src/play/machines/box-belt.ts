import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { place } from "../../world/assets.ts";
import { board, buttonShape, cord, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const STEPS = 6;
/** Who gets a place: whoever pays most, and of two who pay the same the one who was there first. Highest first. */
export const boards = (bids: readonly number[], places: number): number[] => bids.map((_, i) => i).sort((a, b) => bids[b]! - bids[a]! || a - b).slice(0, places);

/** What the cats of every box offer, in the order they queue in. The envelope comes last. */
const CATS = [3, 5, 1, 4, 2, 5, 4];
const MOST_BUTTONS = 5;
const ROUND = 8;
/** Seconds into a round: when the box stands still, when cats start climbing, when the envelope tries, and when the box goes. */
const WHEN = { here: 1, climb: 1.3, each: 0.28, tries: 4.9, stamp: 6.4, goes: 7 };
const BOX = { z: -0.13, width: 0.62, away: 0.96 };
const step = (place: number) => ({ x: 0.255 - place * 0.1, y: 0.33 - place * 0.045 });
const QUEUE = { z: 0.17, from: -0.02, apart: 0.145 };
const ENVELOPE = new THREE.Vector3(-0.42, 0.006, 0.17);
const BUTTON = { across: 0.1, high: 0.02 };
const COLORS = [PAINT.red, PAINT.yellow, PAINT.blue, PAINT.green, PAINT.orange];

interface Rider {
  object: THREE.Group;
  bid: number;
  home: THREE.Vector3;
}

/** A shoebox with six steps in it that leaves every eight seconds with whoever pays most. Everybody stands on what they offer. */
export class BoxBelt extends Machine {
  /** Told when the box with the envelope in it has gone. */
  onSent: (() => void) | null = null;
  /** Told when the envelope had to come back. */
  onRefused: (() => void) | null = null;
  private readonly box: THREE.Object3D;
  private readonly stamp: THREE.Object3D;
  private readonly sand: { top: THREE.Object3D; bottom: THREE.Object3D };
  private readonly cats: Rider[];
  private readonly envelope: Rider & { pile: THREE.Group[]; paper: THREE.Object3D };
  private readonly labels: Label[];
  private time = 0;
  private aboard: number[] = [];
  private isSent = false;

  static async load(sounds: MachineSounds): Promise<BoxBelt> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const belt = new Workbench("belt");
    belt.add("felt", put(board(2.3, 0.02, 0.34, 0.006), 0, 0.03, BOX.z), "#4a4038").add("paint", put(board(2.34, 0.045, 0.03, 0.01), 0, 0.03, BOX.z + 0.18), PAINT.yellow, 0.7).add("paint", put(board(2.34, 0.045, 0.03, 0.01), 0, 0.03, BOX.z - 0.18), PAINT.yellow, 0.7);
    // A card tunnel at each end, long enough to hide a whole box.
    for (const side of [-1, 1]) {
      const mouth = roundedShape(0.44, 0.66, 0.05);
      mouth.holes.push(new THREE.Path(roundedShape(0.36, 0.55, 0.14).getPoints(8).map(({ x, y }) => new THREE.Vector2(x, y - 0.045)).reverse()));
      belt.add("paint", put(cutOut(mouth, 0.03).rotateY(side * -Math.PI / 2), side * 0.5, 0.35, BOX.z), PAINT.teal, 0.6);
      belt.add("paint", put(board(0.66, 0.02, 0.44, 0.008), side * 0.84, 0.68, BOX.z), PAINT.teal, 0.7).add("paint", put(board(0.66, 0.64, 0.02, 0.008), side * 0.84, 0.36, BOX.z + 0.21), PAINT.teal, 0.7).add("paint", put(board(0.66, 0.64, 0.02, 0.008), side * 0.84, 0.36, BOX.z - 0.21), PAINT.teal, 0.7);
      belt.add("matt", put(board(0.02, 0.64, 0.42, 0.004), side * 1.16, 0.36, BOX.z), "#17100c");
      for (let i = 0; i < 3; i++) belt.add("paint", put(lathed(0.05 + i * 0.004, 0.05 + i * 0.004, 0.006, 22, 0.002), side * (0.7 + i * 0.14), 0.36 + (i % 2) * 0.12, BOX.z + 0.223, { tilt: Math.PI / 2 }), COLORS[i], 0.5);
    }
    const box = new Workbench("shoebox");
    box.add("card", put(board(BOX.width, 0.014, 0.28, 0.004, 1.6), 0, 0.007, 0));
    box.add("card", put(board(BOX.width, 0.4, 0.012, 0.004, 1.6), 0, 0.2, -0.14));
    box.add("card", put(board(BOX.width, 0.05, 0.012, 0.004, 1.6), 0, 0.028, 0.14));
    for (const side of [-1, 1]) box.add("card", put(board(0.012, side > 0 ? 0.4 : 0.14, 0.28, 0.004, 1.6), side * (BOX.width / 2), side > 0 ? 0.2 : 0.07, 0));
    for (let i = 0; i < STEPS; i++) box.add("paint", put(board(0.1, step(i).y, 0.2, 0.008), step(i).x, step(i).y / 2 + 0.01, -0.02), i % 2 ? PAINT.cream : PAINT.pink, 0.5);
    const timer = new Workbench("timer");
    for (const y of [0, 0.15]) timer.add("wood", put(lathed(0.045, 0.045, 0.014, 24, 0.004), 0, y, 0));
    for (const angle of [0.5, 2.6, 4.7]) timer.add("wood", put(lathed(0.005, 0.005, 0.15, 8, 0.001), Math.cos(angle) * 0.036, 0.075, Math.sin(angle) * 0.036));
    timer.add("gloss", put(plain(new THREE.CylinderGeometry(0.004, 0.004, 0.1, 8)), 0, 0.07, 0), "#e8b86a");
    const sand = (flip: number) => new Workbench("sand").add("matt", put(plain(new THREE.ConeGeometry(0.03, 0.06, 18).rotateX(flip ? Math.PI : 0)), 0, 0, 0), "#e8a94e").glue();
    const pile = (bid: number, seed: number) => {
      const bench = new Workbench(`pile ${seed}`);
      for (let i = 0; i < bid; i++) bench.add("gloss", put(buttonShape().scale(BUTTON.across, BUTTON.across * 1.35, BUTTON.across), Math.sin(i * 4 + seed) * 0.004, i * BUTTON.high, Math.cos(i * 5 + seed) * 0.004, { turn: i * 1.1 }), COLORS[(i + seed) % COLORS.length]);
      return bench.glue();
    };
    const cats = CATS.map(async (bid, i) => {
      const cat = await place("concrete_cat_statue", { height: 0.13 });
      cat.position.y = bid * BUTTON.high;
      const collar = await new Workbench("collar").add("felt", put(plain(new THREE.TorusGeometry(0.021, 0.0065, 8, 22)), 0, 0.083, 0.006, { tilt: Math.PI / 2 - 0.2 }), COLORS[i % COLORS.length]).glue();
      cat.add(collar);
      return { object: new THREE.Group().add(cat, await pile(bid, i)), bid };
    });
    const paper = new Workbench("envelope");
    paper.add("paper", put(board(0.2, 0.135, 0.012, 0.004), 0, 0.07, 0), "#b98a55");
    paper.add("paper", put(cutOut(new THREE.Shape().moveTo(-0.096, 0.064).lineTo(0.096, 0.064).lineTo(0, -0.012).lineTo(-0.096, 0.064), 0.004, 0.001), 0, 0.07, 0.005), "#c99c66");
    paper.add("gloss", put(lathed(0.016, 0.016, 0.006, 18, 0.002), 0, 0.066, 0.011, { tilt: Math.PI / 2 }), PAINT.red);
    paper.add("knit", cord([[0, 0.066, 0.013], [0.02, 0.05, 0.014], [0.0, 0.035, 0.013]], 0.0025), PAINT.red);
    const stamp = new Workbench("stamp").add("wood", put(lathed(0.03, 0.022, 0.09, 18), 0, 0.09, 0)).add("paint", put(board(0.16, 0.045, 0.09, 0.008), 0, 0.025, 0), PAINT.red, 0.5);
    return new BoxBelt(sounds, {
      belt: await belt.glue(), box: await box.glue(), timer: await timer.glue(), top: await sand(1), bottom: await sand(0), cats: await Promise.all(cats), paper: await paper.glue(), stamp: await stamp.glue(),
      pile: await Promise.all(Array.from({ length: MOST_BUTTONS }, (_, i) => pile(1, i + 2))),
    });
  }
  private constructor(sounds: MachineSounds, made: Record<"belt" | "box" | "timer" | "top" | "bottom" | "paper" | "stamp", THREE.Group> & { cats: { object: THREE.Group; bid: number }[]; pile: THREE.Group[] }) {
    super(sounds);
    this.group.add(made.belt);
    const label = (text: string, size: number, width: number, height: number, ink: string) => new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background: "#c99f66", ink }, 0.12);
    const gone = label("GONE", 74, 0.24, 0.1, "#b3261c");
    gone.mesh.position.set(-0.15, 0.31, -0.131);
    gone.mesh.rotation.z = 0.14;
    this.labels = [gone];
    this.box = this.moving(made.box.add(gone.mesh), -BOX.away, 0.045, BOX.z);
    this.stamp = this.moving(made.stamp, -0.15, 0.9, BOX.z);
    made.timer.add(made.top, made.bottom);
    this.sand = { top: made.top, bottom: made.bottom };
    made.top.position.y = 0.11;
    made.bottom.position.y = 0.037;
    this.box.add(made.timer);
    made.timer.position.set(BOX.width / 2 - 0.055, 0.4, -0.1);
    this.cats = made.cats.map(({ object, bid }, i) => {
      const home = new THREE.Vector3(QUEUE.from + i * QUEUE.apart, 0.006, QUEUE.z + (i % 2) * 0.03);
      return { object: this.moving(object, ...home.toArray()), bid, home };
    });
    const pile = made.pile;
    for (const [i, button] of pile.entries()) {
      button.position.y = i * BUTTON.high;
      button.visible = i === 0;
    }
    const object = new THREE.Group().add(made.paper, ...pile);
    made.paper.position.y = BUTTON.high;
    made.paper.rotation.x = -0.12;
    this.envelope = { object: this.moving(object, ...ENVELOPE.toArray()), bid: 1, home: ENVELOPE, pile, paper: made.paper };
    this.sockets.push({ id: "envelope", on: this.group, at: ENVELOPE.clone().add(new THREE.Vector3(0, 0.14, 0.03)), accepts: ({ id }) => id.startsWith("button-") && this.canAdd });
    gone.mesh.visible = false;
  }
  private get canAdd(): boolean {
    return !this.isSent && this.envelope.bid < MOST_BUTTONS && !this.isMoving(this.envelope.object) && this.envelope.object.parent === this.group;
  }
  /** What the envelope stands on. */
  get bid(): number {
    return this.envelope.bid;
  }
  /** Whether it would get in with what it has. */
  get isEnough(): boolean {
    return boards([...CATS, this.bid], STEPS).includes(CATS.length);
  }
  /** Slides a button that has landed on the envelope in under it. */
  add(button: THREE.Object3D): void {
    button.visible = false;
    const { pile, paper } = this.envelope;
    pile[this.envelope.bid]!.visible = true;
    this.envelope.bid++;
    paper.position.y = this.envelope.bid * BUTTON.high;
    this.sounds.tock(this.envelope.bid);
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.time;
    this.time += dt;
    const at = (moment: number) => before < moment && this.time >= moment;
    const { box, sand } = this;
    const { time } = this;
    const arrives = smoothstep(0, WHEN.here, time);
    const goes = smoothstep(WHEN.goes, ROUND, time);
    if (time < ROUND) box.position.x = -BOX.away * (1 - arrives) + BOX.away * goes;
    const run = Math.min(1, time / WHEN.goes);
    sand.top.scale.setScalar(Math.max(0.02, 1 - run));
    sand.bottom.scale.set(0.4 + 0.6 * run, Math.max(0.02, run), 0.4 + 0.6 * run);
    if (at(WHEN.here)) this.sounds.thump();
    // Without the envelope at first: everybody hopes.
    if (at(WHEN.climb)) for (const [place, i] of boards(CATS, STEPS).entries()) this.climb(this.cats[i]!, place, place * WHEN.each);
    if (at(WHEN.tries) && !this.isSent) this.try();
    this.stamp.position.y = 0.33 + 0.6 * (1 - smoothstep(WHEN.stamp - 0.35, WHEN.stamp, time) + smoothstep(WHEN.stamp + 0.1, WHEN.goes, time));
    this.stamp.position.z = BOX.z - 0.07;
    this.stamp.rotation.x = Math.PI / 2;
    this.stamp.visible = this.stamp.position.y < 0.92;
    if (at(WHEN.stamp)) {
      this.labels[0]!.mesh.visible = true;
      this.sounds.impact(0.4, 2.5, "wood");
      this.sounds.bell(0.35);
    }
    if (time >= ROUND) this.next();
  }
  private climb({ object }: Rider, place: number, wait: number, seconds = 0.4): void {
    const { x, y } = step(place);
    this.send(object, new THREE.Vector3(x + this.box.position.x, y + 0.056, BOX.z - 0.02), { wait, seconds, hop: 0.16, then: () => {
      this.box.attach(object);
      this.sounds.tock(STEPS - place);
    } });
  }
  private try(): void {
    this.aboard = boards([...CATS, this.bid], STEPS);
    const { object, home } = this.envelope;
    const place = this.aboard.indexOf(CATS.length);
    if (place < 0) {
      // Up to the lowest step, a look round, and back.
      this.send(object, new THREE.Vector3(step(STEPS - 1).x - 0.06, 0.16, BOX.z + 0.17), { seconds: 0.5, hop: 0.12, then: () => {
        this.sounds.boing();
        this.send(object, home, { wait: 0.25, seconds: 0.5, hop: 0.05 });
        this.onRefused?.();
      } });
      return;
    }
    this.isSent = true;
    const out = boards(CATS, STEPS).find((i) => !this.aboard.includes(i))!;
    this.send(this.cats[out]!.object, this.cats[out]!.home, { seconds: 0.5, hop: 0.2 });
    // Everybody below it moves down one.
    for (const [lower, i] of this.aboard.entries()) if (lower > place) this.climb(this.cats[i]!, lower, 0.1);
    this.climb(this.envelope, place, 0.25, 0.55);
  }
  /** Another box, and other cats, who offer the same. */
  private next(): void {
    this.time = 0;
    this.labels[0]!.mesh.visible = false;
    if (this.envelope.object.parent === this.box) {
      this.envelope.object.visible = false;
      this.onSent?.();
    }
    for (const [i, { object, home }] of this.cats.entries()) {
      if (object.parent !== this.box) continue;
      this.group.add(object);
      object.position.set(1.35, 0.006, QUEUE.z);
      this.send(object, home, { wait: i * 0.06, seconds: 0.8, hop: 0.08, turn: turned(0) });
    }
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
  }
}
