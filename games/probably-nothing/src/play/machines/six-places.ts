import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, buttonShape, cord, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const PLACES = 6;
/** Who gets a place: whoever pays most, and of two who pay the same the one who was there first. Highest first. */
export const boards = (bids: readonly number[], places: number): number[] => bids.map((_, i) => i).sort((a, b) => bids[b]! - bids[a]! || a - b).slice(0, places);

/** What the cats pay, in buttons, in the order they sit in. The last of them has paid least. */
const CATS = [5, 4, 4, 3, 3, 2];
const LAST = CATS.length - 1;
const COATS = ["#8f8a99", "#e8a24c", "#f3e2bf", "#7a5a48", "#e79aa2", "#e27a34"] as const;
/** What the envelope pays before anybody helps it, and what somebody has left for it. */
const FIRST_BID = 1;
const GIVEN = 2;

const BUTTON = { across: 0.17, high: 0.042 };
const CAT = 0.25;
const BOX = { x: -0.14, z: -0.12, seat: 0.2, floor: 0.08, back: 0.76, depth: 0.25 };
const WIDTH = PLACES * BOX.seat + 0.05;
const seatX = (place: number) => (place - (PLACES - 1) / 2) * BOX.seat;
/** High, and its number to the left, to be seen past the whistle where the picture is narrow. */
const STAND = new THREE.Vector3(0.82, 0.25, -0.02);
/** In front, where there is room for whoever has just lost a place. */
const FLOOR = new THREE.Vector3(0.46, 0.004, 0.17);
/** A board on the left with two buttons on it, one above the other. It leans back, to be seen. */
const GIFT = { x: -0.99, y: 0.16, z: 0.06, apart: 0.19, tilt: 1.15 };
/** Of the numbers in front, in thousandths of a metre. */
const PRICE = 118;
const ROPE = { y: 1.06, metres: 22 };
/** Seconds after everything is ready: the last cat takes the last place, the envelope tries to, and comes back. */
const TRIES = { cat: 0.2, envelope: 1, back: 1.65, over: 2.5 };
/** Seconds after the envelope has paid enough. */
const LEAVES = { looks: 0.25, out: 0.7, in: 1.05, bell: 1.85, goes: 2.1, gone: 4.6, up: 2.7, meow: 4.7, over: 5.2 };

type Doing = "waiting" | "trying" | "asking" | "leaving" | "gone";
interface Rider {
  object: THREE.Group;
  head: THREE.Object3D;
}

/** A box with six places in it, taken by cats who stand on what they paid. The rope it hangs from goes down the line. */
export class SixPlaces extends Machine {
  private doing: Doing = "waiting";
  private since = 0;
  private time = 0;
  private readonly box: THREE.Object3D;
  private readonly cats: Rider[];
  private readonly envelope: THREE.Object3D;
  /** The envelope without what it stands on. */
  private readonly paper: THREE.Object3D;
  private readonly socket: Socket;
  private readonly prices: { box: Label[]; stand: Label };
  private readonly name: Label;
  /** How many buttons are under the envelope. */
  bid = FIRST_BID;
  private sinceBid = 9;
  /** How far the paper has risen from its buttons. */
  private lift = 0;

  /** How far things shake, squash and swing: 0 for whoever asked for less of that. */
  private readonly sway: number;

  /** `number` is that of the real block. */
  static async load(sounds: MachineSounds, number: number, isCalm = false): Promise<SixPlaces> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const still = new Workbench("six places");
    // What the rope starts from.
    const post = 0.57;
    still.add("paint", put(board(0.055, ROPE.y + 0.06, 0.055, 0.014), post, (ROPE.y + 0.06) / 2, -0.25), PAINT.red, 0.6).add("paint", put(board(post - BOX.x + 0.12, 0.05, 0.055, 0.014), (post + BOX.x) / 2, ROPE.y + 0.05, -0.25), PAINT.red, 0.6);
    still.add("knit", cord(Array.from({ length: 24 }, (_, i) => [BOX.x, ROPE.y, 0.05 - (i / 23) * ROPE.metres] as const), 0.012, 120), PAINT.yellow);
    still.add("paint", put(board(0.27, STAND.y, 0.27, 0.012), STAND.x, STAND.y / 2, STAND.z), PAINT.teal, 0.6);
    still.add("paint", put(board(0.25, 0.44, 0.025, 0.014), GIFT.x, 0.235, GIFT.z - 0.05, { tilt: GIFT.tilt - Math.PI / 2 }), PAINT.teal, 0.6).add("wood", put(board(0.035, 0.36, 0.03, 0.008), GIFT.x, 0.17, GIFT.z - 0.19, { tilt: 0.3 }));

    const box = new Workbench("box with six places");
    const { floor, back, depth } = BOX;
    box.add("paint", put(board(WIDTH, floor, depth, 0.012), 0, floor / 2, 0), PAINT.blue, 0.5);
    box.add("paint", put(board(WIDTH, back, 0.022, 0.01), 0, back / 2, -depth / 2), PAINT.blue, 0.5);
    box.add("paint", put(board(WIDTH, 0.16, 0.022, 0.008), 0, 0.08, depth / 2), PAINT.navy, 0.5);
    for (const side of [-1, 1]) {
      box.add("paint", put(board(0.03, side < 0 ? 0.5 : 0.24, depth, 0.01), side * (WIDTH / 2), side < 0 ? 0.25 : 0.12, 0), PAINT.blue, 0.5);
      box.add("knit", cord([[side * (WIDTH / 2 - 0.02), back - 0.03, -depth / 2 + 0.03], [side * 0.3, (ROPE.y + back) / 2, -0.02], [0, ROPE.y - 0.09, 0]], 0.009), PAINT.red);
    }
    for (let place = 1; place < PLACES; place++) box.add("paint", put(board(0.01, 0.15, depth - 0.03, 0.003), seatX(place) - BOX.seat / 2, 0.14, 0), PAINT.cream, 0.4);
    // Two wheels that run along the rope.
    for (const side of [-1, 1]) box.add("paint", put(lathed(0.05, 0.05, 0.03, 26, 0.008), 0, ROPE.y - 0.045 + 0.09, side * 0.07, { tilt: 0, lean: Math.PI / 2 }), PAINT.red, 0.4);
    box.add("wood", put(board(0.05, 0.14, 0.2, 0.012), 0, ROPE.y - 0.045, 0));

    const pile = (bid: number, bench: Workbench, colors: readonly string[]) => {
      for (let i = 0; i < bid; i++) bench.add("gloss", put(buttonShape().scale(BUTTON.across, BUTTON.high * 7, BUTTON.across), Math.sin(i * 4 + bid) * 0.004, i * BUTTON.high, Math.cos(i * 5 + bid) * 0.004, { turn: i * 1.1 }), colors[i % colors.length]);
      return bench.glue();
    };
    const own = (i: number) => pile(1, new Workbench(`own button ${i}`), [PAINT.yellow]);
    return new SixPlaces(sounds, number, isCalm, {
      still: await still.glue(), box: await box.glue(), envelope: await envelopeOf(), first: await own(0),
      given: await Promise.all(Array.from({ length: GIVEN }, (_, i) => own(i + 1))),
      cats: await Promise.all(CATS.map(async (bid, i) => {
        const { body, head } = await catOf(COATS[i]!);
        const object = new THREE.Group().add(body, await pile(bid, new Workbench(`paid ${i}`), [PAINT.red, PAINT.cream]));
        body.position.y = bid * BUTTON.high;
        return { object, head };
      })),
    });
  }
  private constructor(sounds: MachineSounds, number: number, isCalm: boolean, made: Record<"still" | "box" | "envelope" | "first", THREE.Group> & { given: THREE.Group[]; cats: Rider[] }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.group.add(made.still);
    const label = (text: string, size: number, width: number, height: number, on: THREE.Object3D, [x, y, z]: readonly [number, number, number], background: string = "#f8efd6") => {
      const made = new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background, ink: "#2e2018" }, 0.14);
      made.mesh.position.set(x, y, z);
      on.add(made.mesh);
      return made;
    };
    const inFront = BOX.depth / 2 + 0.013;
    this.name = label(`Box ${number.toLocaleString("en-US")}. Six places.`, 74, 0.94, 0.1, made.box, [0, BOX.back - 0.065, -BOX.depth / 2 + 0.013]);
    this.prices = {
      box: CATS.map((bid, place) => label(String(bid), PRICE, 0.13, 0.115, made.box, [seatX(place), 0.088, inFront])),
      stand: label(String(FIRST_BID), PRICE, 0.13, 0.115, this.group, [STAND.x - 0.066, STAND.y - 0.064, STAND.z + 0.137], PAINT.yellow),
    };
    this.box = this.moving(made.box, BOX.x, 0, BOX.z);
    this.cats = made.cats.map((cat, place) => {
      if (place === LAST) this.moving(cat.object, FLOOR.x, FLOOR.y, FLOOR.z);
      else this.box.add(cat.object), cat.object.position.set(seatX(place), BOX.floor, 0);
      return cat;
    });
    made.first.position.y = 0;
    this.envelope = this.moving(new THREE.Group().add(made.first, made.envelope), ...STAND.toArray());
    made.envelope.position.y = BUTTON.high;
    this.paper = made.envelope;
    this.socket = { id: "envelope", on: this.group, at: new THREE.Vector3(), accepts: ({ id }) => id.startsWith("given-") && this.doing === "asking" };
    this.sockets.push(this.socket);
    this.showPlace();
    this.grips.push(...made.given.map((object, i) => this.offer(object, i)));
  }
  private offer(button: THREE.Object3D, i: number): Grip {
    // The upper one is the first to go.
    const up = GIFT.apart * (0.5 - i);
    this.moving(button, GIFT.x, GIFT.y + 0.1 + up * Math.sin(GIFT.tilt), GIFT.z - 0.005 - up * Math.cos(GIFT.tilt)).rotation.x = GIFT.tilt;
    return { id: `given-${i}`, on: this.group, object: button, radius: 0.1, enabled: false, verb: "carry", mass: 0.15, sockets: this.sockets, onDrop: (socket) => socket && this.add(button) };
  }
  /** Buttons go in under the envelope, on top of those it has. */
  private showPlace(): void {
    this.socket.at.copy(STAND).setY(STAND.y + this.bid * BUTTON.high);
  }
  private add(button: THREE.Object3D): void {
    this.envelope.add(button);
    button.position.set(0, this.bid * BUTTON.high, 0);
    button.quaternion.identity();
    this.bid++;
    this.sinceBid = 0;
    this.prices.stand.write([{ text: String(this.bid), size: PRICE, font: FONTS.hand, weight: 400 }]);
    this.sounds.tock(this.bid);
    this.showPlace();
    this.enable();
    if (this.isEnough) this.begin("leaving");
  }
  private enable(): void {
    for (const [i, grip] of this.grips.entries()) grip.enabled = this.doing === "asking" && i === this.bid - FIRST_BID;
  }
  private begin(doing: Doing): void {
    [this.doing, this.since] = [doing, 0];
    this.enable();
  }
  /** Whether it would get in with what it has. */
  private get isEnough(): boolean {
    return boards([...CATS, this.bid], PLACES).includes(CATS.length);
  }

  /** The last place is taken, and the envelope finds out. */
  open(): void {
    if (this.doing === "waiting") this.begin("trying");
  }
  /** Which button goes where next. */
  get next(): { do: "carry"; grip: Grip; to: Socket } | null {
    const grip = this.grips.find(({ enabled }) => enabled);
    return grip ? { do: "carry", grip, to: this.socket } : null;
  }
  /** Who sits in the box, with what they paid. */
  get aboard(): string[] {
    const seats: [THREE.Object3D, string][] = [...this.cats.map(({ object }, i): [THREE.Object3D, string] => [object, `cat ${CATS[i]}`]), [this.envelope, `envelope ${this.bid}`]];
    return seats.flatMap(([object, name]) => (object.parent === this.box ? name : []));
  }
  get isOver(): boolean {
    return this.doing === "gone";
  }
  /** The box has gone with the envelope in it, whoever did it. */
  finish(): void {
    this.bid = FIRST_BID + GIVEN;
    this.begin("gone");
    this.stop(this.envelope);
    this.box.attach(this.envelope);
    this.box.visible = false;
    for (const { object } of this.grips) object.visible = false;
    const { object } = this.cats[LAST]!;
    this.stop(object);
    this.group.attach(object);
    object.position.copy(STAND);
    object.quaternion.identity();
    this.prices.stand.write([{ text: String(CATS[LAST]), size: PRICE, font: FONTS.hand, weight: 400 }]);
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.sinceBid += dt;
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before <= moment && this.since > moment;
    if (this.doing === "trying") this.try(at);
    if (this.doing === "leaving") this.go(at);
    this.settlePaper(dt);
    for (const [i, cat] of this.cats.entries()) this.turnHead(cat, i, dt);
  }
  private inBox(place: number): THREE.Vector3 {
    return new THREE.Vector3(BOX.x + seatX(place), BOX.floor, BOX.z);
  }
  private try(at: (moment: number) => boolean): void {
    const { object } = this.cats[LAST]!;
    if (at(TRIES.cat)) this.send(object, this.inBox(LAST), { seconds: 0.5, hop: 0.24, then: () => {
      this.box.attach(object);
      this.sounds.tock(1);
    } });
    if (at(TRIES.envelope)) this.send(this.envelope, new THREE.Vector3(BOX.x + WIDTH / 2 + 0.14, 0.14, BOX.z + 0.04), { seconds: 0.42, hop: 0.16, turn: turned(0, 0, 0.16), then: () => this.sounds.boing() });
    if (at(TRIES.back)) this.send(this.envelope, STAND, { seconds: 0.45, hop: 0.08 });
    if (at(TRIES.over)) this.begin("asking");
  }
  private go(at: (moment: number) => boolean): void {
    const { object } = this.cats[LAST]!;
    if (at(LEAVES.looks)) this.sounds.meow();
    if (at(LEAVES.out)) this.send(object, FLOOR, { seconds: 0.5, hop: 0.26 });
    if (at(LEAVES.in)) {
      this.send(this.envelope, this.inBox(LAST), { seconds: 0.55, hop: 0.22, then: () => {
        this.box.attach(this.envelope);
        this.sounds.thump();
        this.prices.box[LAST]!.write([{ text: String(this.bid), size: PRICE, font: FONTS.hand, weight: 400 }]);
      } });
    }
    if (at(LEAVES.bell)) this.sounds.bell(0.6);
    if (at(LEAVES.goes)) this.sounds.creak(1.2);
    if (at(LEAVES.up)) {
      this.send(object, STAND, { seconds: 0.45, hop: 0.16, then: () => this.sounds.tock(0) });
      this.prices.stand.write([{ text: String(CATS[LAST]), size: PRICE, font: FONTS.hand, weight: 400 }]);
    }
    if (at(LEAVES.meow)) this.sounds.meow();
    const gone = clamp((this.since - LEAVES.goes) / (LEAVES.gone - LEAVES.goes), 0, 1);
    const { box } = this;
    // Off the tray first, and then away down the line, swinging.
    box.position.set(BOX.x, 0.06 * smoothstep(0, 0.12, gone), BOX.z - gone ** 2.2 * (ROPE.metres - 1));
    box.rotation.x = Math.sin(gone * 14) * 0.07 * this.sway * smoothstep(0, 0.1, gone);
    box.visible = gone < 1;
    if (at(LEAVES.over)) this.begin("gone");
  }
  /** The paper makes room for a button that is on its way, jumps when it goes in, and hangs its head while it isn't enough. */
  private settlePaper(dt: number): void {
    const { paper, sinceBid } = this;
    const up = sinceBid < 0.32 ? Math.sin((sinceBid / 0.32) * Math.PI) * 0.07 : 0;
    const isOffered = this.grips.some(({ enabled, object }) => enabled && object.position.x > GIFT.x + 0.1);
    this.lift = approach(this.lift, isOffered ? 0.055 : 0, 14, dt);
    paper.position.y = this.bid * BUTTON.high + Math.max(up, this.lift);
    const isSad = this.doing === "asking" && sinceBid > 1 && !isOffered;
    paper.rotation.x = approach(paper.rotation.x, isSad ? 0.2 : -0.1, 6, dt);
    paper.rotation.z = this.doing === "leaving" && this.since < LEAVES.in ? Math.sin(this.time * 14) * 0.07 * this.sway : approach(paper.rotation.z, 0, 8, dt);
  }
  private turnHead({ head }: Rider, i: number, dt: number): void {
    const isLast = i === LAST;
    const seesEnvelope = this.doing === "trying" ? this.since > TRIES.envelope - 0.2 : this.doing === "asking" ? this.sinceBid < 1.1 : this.doing === "leaving" && this.since < LEAVES.goes - 0.3 && !(isLast && this.since > LEAVES.out);
    // Left behind, it looks after them, and then at whoever did that.
    const looksAfter = isLast && this.doing === "leaving" && this.since > LEAVES.up && this.since < LEAVES.meow - 0.4;
    const wanted = looksAfter ? -2.7 : seesEnvelope ? 0.75 : Math.sin(this.time * 0.6 + i * 2.1) * 0.2;
    head.rotation.y = approach(head.rotation.y, wanted, 9, dt);
    head.rotation.z = Math.sin(this.time * 0.9 + i * 1.3) * 0.05;
  }
  override dispose(): void {
    super.dispose();
    for (const label of [this.name, this.prices.stand, ...this.prices.box]) label.dispose();
  }
}

/** Somebody has made it out of a wooden egg and a ball. It sits on y = 0 and faces +z, and its head turns. */
async function catOf(coat: string): Promise<{ body: THREE.Group; head: THREE.Object3D }> {
  const pale = "#fff3dc";
  const body = new Workbench(`cat ${coat}`);
  body.add("paint", plain(new THREE.LatheGeometry([[0, 0], [0.06, 0.002], [0.071, 0.022], [0.066, 0.07], [0.046, 0.12], [0, 0.135]].map(([x, y]) => new THREE.Vector2(x, y)), 30)), coat, 0.4);
  body.add("paint", put(plain(new THREE.SphereGeometry(0.044, 20, 14).scale(0.85, 1.25, 0.6)), 0, 0.062, 0.043), pale);
  for (const side of [-1, 1]) body.add("paint", put(plain(new THREE.SphereGeometry(0.02, 14, 10).scale(1, 0.75, 1.3)), side * 0.028, 0.014, 0.062), pale);
  body.add("knit", cord([[0.03, 0.015, -0.05], [0.075, 0.02, -0.03], [0.086, 0.05, 0.005], [0.078, 0.075, 0.02]], 0.0115), coat);
  const head = new Workbench(`head of ${coat}`);
  head.add("paint", put(plain(new THREE.SphereGeometry(0.066, 28, 18).scale(1.08, 0.9, 0.92)), 0, 0.045, 0), coat, 0.4);
  const ear = (size: number) => new THREE.Shape().moveTo(-0.027 * size, 0).lineTo(0.027 * size, 0).lineTo(0, 0.05 * size).lineTo(-0.027 * size, 0);
  for (const side of [-1, 1]) {
    head.add("paint", put(cutOut(ear(1), 0.018, 0.003), side * 0.04, 0.084, -0.01, { lean: -side * 0.22 }), coat).add("paint", put(cutOut(ear(0.55), 0.004, 0.001), side * 0.042, 0.088, 0.008, { lean: -side * 0.22 }), "#f0a9a4");
    head.add("gloss", put(plain(new THREE.SphereGeometry(0.0115, 14, 10).scale(1, 1.35, 0.6)), side * 0.026, 0.055, 0.055), "#17120f");
    head.add("paint", put(plain(new THREE.SphereGeometry(0.017, 14, 10).scale(1, 0.8, 0.7)), side * 0.013, 0.029, 0.054), pale);
  }
  head.add("gloss", put(plain(new THREE.SphereGeometry(0.0085, 12, 8).scale(1.2, 0.8, 0.8)), 0, 0.04, 0.064), "#d9577a");
  const [torso, top] = [await body.glue(), await head.glue()];
  top.position.y = 0.115;
  torso.add(top);
  torso.scale.setScalar(CAT / 0.25);
  return { body: torso, head: top };
}

/** The brown one with the yellow stamp that somebody sends her mother every month. */
async function envelopeOf(): Promise<THREE.Group> {
  const { width, height } = { width: 0.25, height: 0.18 };
  const bench = new Workbench("brown envelope");
  bench.add("paper", put(board(width, height, 0.022, 0.006), 0, height / 2, 0), "#b9824a");
  const flap = new THREE.Shape().moveTo(-width / 2 + 0.006, height - 0.006).lineTo(width / 2 - 0.006, height - 0.006).lineTo(0, height * 0.42).lineTo(-width / 2 + 0.006, height - 0.006);
  bench.add("paper", put(cutOut(flap, 0.006, 0.0015), 0, 0, 0.01), "#cf9a5e");
  bench.add("paint", put(board(0.052, 0.06, 0.006, 0.002), width / 2 - 0.036, height - 0.04, 0.017), PAINT.yellow);
  bench.add("felt", put(lathed(0.013, 0.013, 0.004, 16, 0.001), width / 2 - 0.036, height - 0.04, 0.021, { tilt: Math.PI / 2 }), PAINT.red);
  // Two eyes and a mouth, like everything else that has to queue.
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.011, 14, 10).scale(1, 1.35, 0.6)), side * 0.032, 0.062, 0.013), "#17120f");
  bench.add("matt", put(plain(new THREE.TorusGeometry(0.013, 0.0035, 6, 14, Math.PI)), 0, 0.034, 0.013, { lean: Math.PI }), "#4a2a1a");
  return bench.glue();
}
