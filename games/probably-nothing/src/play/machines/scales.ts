import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, buttonShape, cord, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Jury } from "./jury.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** What each of them has paid, in buttons, which is what they weigh here. */
const CAT_PAID = 2;
const ENVELOPE_PAID = 1;
/** What somebody has left on the tray for the envelope. */
const GIVEN = 2;

const PLACES = 6;
const COATS = ["#8f8a99", "#e8a24c", "#f3e2bf", "#7a5a48", "#e79aa2"] as const;
const LAST_COAT = "#e27a34";
const BUTTON = { across: 0.2, high: 0.05 };

const SCALE = { x: -0.4, z: 0, high: 0.82, arm: 0.4, hangs: 0.46, pan: 0.18, tips: 0.4 };
/** How hard the beam comes back to where it belongs, and how soon it stops swinging. */
const SPRING = { pulls: 70, slows: 3.4, slowsCalm: 17 };
/** The box with the places in it is smaller than it was drawn, to stand beside the scales. */
const BOX = { x: 0.74, z: -0.1, size: 0.72, seat: 0.2, floor: 0.08, back: 0.76, depth: 0.25, rope: 1.0 };
const WIDTH = PLACES * BOX.seat + 0.05;
const seatX = (place: number) => (place - (PLACES - 1) / 2) * BOX.seat;
/** The place that is still free is the one next to the scales. */
const FREE = 0;
const ROPE_METRES = 22;
/** A shelf over the whole of it, that the rope hangs from and the jury stands on. */
const SHELF = { y: 1.02, z: -0.27, from: -1.0, to: 1.18 };
/** Where the wall behind the scales ends, and the box begins. */
const WALL_TO = 0.2;
const JURY = [-0.78, -0.4, -0.02].map((x) => new THREE.Vector3(x, SHELF.y + 0.02, SHELF.z));
/** The end of the queue. */
const QUEUE = new THREE.Vector3(-1.02, 0.004, 0.17);
/** A little slope in front with the two buttons on it, to be seen from above. */
const GIFT = { x: SCALE.x, y: 0.125, z: 0.215, apart: 0.25, tilt: 1.0 };

type Doing = "weighing" | "leaving" | "gone";
/** Seconds after a button has landed on the cat's side. */
const REFUSED = { purrs: 0.2, slides: 0.95, over: 1.5 };
/** Seconds after the envelope has got enough. */
const LEAVES = { flies: 0.13, lands: 1.15, hops: 1.35, bell: 2.0, goes: 2.2, meow: 2.5, gone: 4.2, over: 3.5 };

/** The last cat in one pan, a brown envelope in the other, and one place left. Whoever has paid most gets it. */
export class Scales extends Machine {
  /** How many buttons are under the envelope. */
  bid = ENVELOPE_PAID;
  /** On the cat's side, until she has pushed it off again. */
  private refused: { button: THREE.Object3D; since: number } | null = null;
  private doing: Doing = "weighing";
  private since = 0;
  private sinceLanded = 9;
  private time = 0;
  private isOpen = false;
  /** How far the beam leans to the cat, in radians, and how fast it gets there. */
  private lean = SCALE.tips;
  private swing = 0;
  private readonly beam: THREE.Object3D;
  private readonly pans: Record<"cat" | "envelope", THREE.Group>;
  private readonly cat: THREE.Object3D;
  private readonly heads: THREE.Object3D[];
  private readonly envelope: THREE.Object3D;
  private readonly box: THREE.Object3D;
  private readonly boxAt: THREE.Vector3;
  private readonly name: Label;
  private readonly queueSign: Label;
  private readonly jury: Jury;
  private readonly toEnvelope: Socket;
  private readonly toCat: Socket;
  private readonly homes: { at: THREE.Vector3; turn: THREE.Quaternion }[] = [];
  /** How far things shake, squash and swing: 0 for whoever asked for less of that. */
  private readonly sway: number;

  /** `number` is that of the real block. */
  static async load(sounds: MachineSounds, number: number, isCalm = false): Promise<Scales> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const still = new Workbench("scales of justice");
    still.add("paint", put(lathed(0.15, 0.19, 0.05, 40, 0.014), SCALE.x, 0.025, SCALE.z - 0.04), PAINT.navy, 0.5).add("paint", put(lathed(0.026, 0.036, SCALE.high - 0.05, 24, 0.008), SCALE.x, SCALE.high / 2 + 0.02, SCALE.z - 0.04), PAINT.red, 0.5);
    still.add("gold", put(plain(new THREE.SphereGeometry(0.045, 24, 16)), SCALE.x, SCALE.high + 0.045, SCALE.z - 0.04), "#f0c04a");
    const middle = (SHELF.from + SHELF.to) / 2;
    still.add("paint", put(board(SHELF.to - SHELF.from, 0.04, 0.13, 0.012), middle, SHELF.y, SHELF.z), PAINT.teal, 0.6);
    for (const x of [SHELF.from + 0.03, WALL_TO, SHELF.to - 0.03]) still.add("paint", put(board(0.045, SHELF.y, 0.045, 0.012), x, SHELF.y / 2, SHELF.z), PAINT.teal, 0.6);
    // The hall behind it is full of things, and here it has to be seen at once which side is lower.
    still.add("paint", put(board(WALL_TO - SHELF.from, SHELF.y - 0.04, 0.012, 0.004), (WALL_TO + SHELF.from) / 2, SHELF.y / 2, SHELF.z - 0.01), PAINT.cream, 0.4);
    still.add("knit", cord(Array.from({ length: 24 }, (_, i) => [BOX.x, SHELF.y - 0.06, SHELF.z + 0.2 - (i / 23) * ROPE_METRES] as const), 0.012, 120), PAINT.yellow);
    const { x, y, z, tilt } = GIFT;
    still.add("paint", put(board(0.52, 0.2, 0.02, 0.01), x, y - 0.01, z - 0.02, { tilt: tilt - Math.PI / 2 }), PAINT.yellow, 0.6);
    still.add("wood", put(board(0.03, 0.48, 0.03, 0.008), QUEUE.x - 0.1, 0.24, QUEUE.z - 0.14));

    const beam = new Workbench("beam").add("paint", put(board(SCALE.arm * 2 + 0.06, 0.045, 0.04, 0.014), 0, 0, 0), PAINT.red, 0.4);
    for (const side of [-1, 1]) beam.add("gold", put(plain(new THREE.SphereGeometry(0.028, 18, 12)), side * SCALE.arm, 0, 0), "#f0c04a");
    const panOf = (id: string) => {
      const bench = new Workbench(id).add("gold", put(lathed(SCALE.pan, SCALE.pan * 0.72, 0.028, 40, 0.008), 0, -0.016, 0), "#f0c04a");
      for (let i = 0; i < 3; i++) {
        const angle = Math.PI / 2 + (i / 3) * Math.PI * 2;
        bench.add("knit", cord([[Math.cos(angle) * (SCALE.pan - 0.012), 0, -Math.sin(angle) * (SCALE.pan - 0.012)], [Math.cos(angle) * 0.1, SCALE.hangs * 0.55, -Math.sin(angle) * 0.1], [0, SCALE.hangs, 0]], 0.006), PAINT.cream);
      }
      return bench.glue();
    };

    const box = new Workbench("box with six places");
    const { floor, back, depth } = BOX;
    box.add("paint", put(board(WIDTH, floor, depth, 0.012), 0, floor / 2, 0), PAINT.blue, 0.5).add("paint", put(board(WIDTH, back, 0.022, 0.01), 0, back / 2, -depth / 2), PAINT.blue, 0.5).add("paint", put(board(WIDTH, 0.13, 0.022, 0.008), 0, 0.065, depth / 2), PAINT.navy, 0.5);
    for (const side of [-1, 1]) {
      box.add("paint", put(board(0.03, side < 0 ? 0.16 : 0.5, depth, 0.01), side * (WIDTH / 2), side < 0 ? 0.08 : 0.25, 0), PAINT.blue, 0.5);
      box.add("knit", cord([[side * (WIDTH / 2 - 0.02), back - 0.03, -depth / 2 + 0.03], [side * 0.3, (BOX.rope + back) / 2, -0.02], [0, BOX.rope + 0.2, 0]], 0.012), PAINT.red);
    }
    for (let place = 1; place < PLACES; place++) box.add("paint", put(board(0.01, 0.15, depth - 0.03, 0.003), seatX(place) - BOX.seat / 2, 0.14, 0), PAINT.cream, 0.4);
    // Two wheels that run along the rope.
    for (const side of [-1, 1]) box.add("paint", put(lathed(0.06, 0.06, 0.035, 26, 0.008), 0, BOX.rope + 0.29, side * 0.09, { lean: Math.PI / 2 }), PAINT.red, 0.4);

    const button = (id: string, color: string) => new Workbench(id).add("gloss", put(buttonShape().scale(BUTTON.across, BUTTON.high * 7, BUTTON.across), 0, 0, 0), color).glue();
    const pile = (id: string, count: number, color: string) => Promise.all(Array.from({ length: count }, async (_, i) => {
      const made = await button(`${id} ${i}`, color);
      made.position.y = i * BUTTON.high;
      made.rotation.y = i * 1.1;
      return made;
    }));
    const [made, crossbar, catPan, envelopePan, boxMade, envelope, cat, others, catPaid, envelopePaid, given, jury] = await Promise.all([
      still.glue(), beam.glue(), panOf("the cat's pan"), panOf("the envelope's pan"), box.glue(), envelopeOf(), catOf(LAST_COAT), Promise.all(COATS.map(catOf)),
      pile("paid by the cat", CAT_PAID, PAINT.red), pile("paid by the envelope", ENVELOPE_PAID, PAINT.blue), pile("given", GIVEN, PAINT.blue), Jury.load(JURY, isCalm),
    ]);
    return new Scales(sounds, number, isCalm, { still: made, beam: crossbar, catPan, envelopePan, box: boxMade, envelope, cat, others, catPaid, envelopePaid, given, jury });
  }
  private constructor(sounds: MachineSounds, number: number, isCalm: boolean, made: Record<"still" | "beam" | "catPan" | "envelopePan" | "box" | "envelope", THREE.Group> & { cat: Cat; others: Cat[]; catPaid: THREE.Group[]; envelopePaid: THREE.Group[]; given: THREE.Group[]; jury: Jury }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.jury = made.jury;
    this.group.add(made.still, made.jury.group);
    const label = (text: string, size: number, width: number, height: number, on: THREE.Object3D, [x, y, z]: readonly [number, number, number], background = "#f8efd6") => {
      const sign = new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background, ink: "#2e2018" }, 0.14);
      sign.mesh.position.set(x, y, z);
      on.add(sign.mesh);
      return sign;
    };
    this.name = label(`Box ${number.toLocaleString("en-US")}. Six places.`, 92, 1.12, 0.13, made.box, [0, BOX.back - 0.08, -BOX.depth / 2 + 0.013]);
    this.queueSign = label("queue", 86, 0.24, 0.1, this.group, [QUEUE.x - 0.01, 0.5, QUEUE.z - 0.12], PAINT.yellow);
    this.beam = this.moving(made.beam, SCALE.x, SCALE.high, SCALE.z);
    this.pans = { cat: this.moving(made.catPan), envelope: this.moving(made.envelopePan) };
    this.boxAt = new THREE.Vector3(BOX.x, 0.02, BOX.z);
    this.box = this.moving(made.box, ...this.boxAt.toArray());
    this.box.scale.setScalar(BOX.size);
    for (const [i, { body }] of made.others.entries()) {
      this.box.add(body);
      body.position.set(seatX(i + 1), BOX.floor, 0);
    }
    this.cat = new THREE.Group().add(made.cat.body, ...made.catPaid);
    made.cat.body.position.y = CAT_PAID * BUTTON.high;
    made.cat.body.scale.setScalar(CAT_SIZE);
    this.pans.cat.add(this.cat);
    this.heads = [made.cat.head, ...made.others.map(({ head }) => head)];
    this.envelope = made.envelope;
    this.pans.envelope.add(...made.envelopePaid, made.envelope);

    const socket = (id: string, on: THREE.Object3D): Socket => ({ id, on, at: new THREE.Vector3(), snapsWithin: 0.07, accepts: () => this.isOpen && this.doing === "weighing" && this.refused === null });
    [this.toEnvelope, this.toCat] = [socket("envelope", made.envelopePan), socket("cat", made.catPan)];
    this.toCat.at.y = CAT_PAID * BUTTON.high;
    this.toCat.at.z = 0.09;
    this.sockets.push(this.toEnvelope, this.toCat);
    for (const [i, object] of made.given.entries()) {
      const home = { at: new THREE.Vector3(GIFT.x + (i - (GIVEN - 1) / 2) * GIFT.apart, GIFT.y + 0.005, GIFT.z), turn: turned(GIFT.tilt) };
      this.homes.push(home);
      this.moving(object, ...home.at.toArray()).quaternion.copy(home.turn);
      const grip: Grip = { id: `given-${i}`, on: this.group, object, radius: 0.12, enabled: false, verb: "carry", mass: 0.5, sockets: this.sockets, onDrop: (to) => to && this.land(grip, to) };
      this.grips.push(grip);
    }
    this.hang();
    this.settleEnvelope(9);
  }

  /** From now on the buttons can be picked up. */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    for (const grip of this.grips) grip.enabled = true;
  }
  /** Which button goes where next. */
  get next(): { do: "carry"; grip: Grip; to: Socket } | null {
    const grip = this.refused ? undefined : this.grips.find(({ enabled }) => enabled);
    return grip ? { do: "carry", grip, to: this.toEnvelope } : null;
  }
  /** Who has the last place. */
  get aboard(): "envelope" | null {
    return this.envelope.parent === this.box ? "envelope" : null;
  }
  /** Which side is lower, if either is. */
  get heavier(): "cat" | "envelope" | null {
    const more = CAT_PAID + Number(this.refused !== null) - this.bid;
    return more === 0 ? null : more > 0 ? "cat" : "envelope";
  }
  get isOver(): boolean {
    return this.doing === "gone";
  }
  applaud(): void {
    this.jury.clap();
  }

  private land(grip: Grip, to: Socket): void {
    const button = grip.object;
    grip.enabled = false;
    this.sinceLanded = 0;
    this.swing += to === this.toCat ? 1.6 : -2.6;
    this.sounds.impact(0.9, 4, "brass");
    if (to === this.toCat) {
      this.refused = { button, since: 0 };
      return;
    }
    button.position.set(0, this.bid * BUTTON.high, 0);
    this.bid++;
    this.sounds.tock(this.bid);
    this.showPlace();
    if (this.bid > CAT_PAID) [this.doing, this.since] = ["leaving", 0];
  }
  /** Buttons go in under the envelope, on top of those it has. */
  private showPlace(): void {
    this.toEnvelope.at.y = this.bid * BUTTON.high;
  }
  /** The box has gone with the envelope in it, whoever did it. */
  finish(): void {
    this.bid = ENVELOPE_PAID + GIVEN;
    this.refused = null;
    this.doing = "gone";
    this.since = LEAVES.gone;
    for (const [i, grip] of this.grips.entries()) {
      const { object } = grip;
      grip.enabled = false;
      this.stop(object);
      this.pans.envelope.add(object);
      object.position.set(0, (ENVELOPE_PAID + i) * BUTTON.high, 0);
      object.quaternion.identity();
    }
    this.stop(this.envelope);
    this.box.add(this.envelope);
    this.box.visible = false;
    this.stop(this.cat);
    this.group.attach(this.cat);
    this.cat.position.copy(QUEUE);
    this.cat.quaternion.identity();
    this.jury.isPuzzled = false;
  }

  override update(dt: number): void {
    this.weigh(dt);
    super.update(dt);
    this.time += dt;
    this.sinceLanded += dt;
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before <= moment && this.since > moment;
    if (this.refused) this.refuse(this.refused, dt);
    if (this.doing !== "weighing") this.go(at);
    if (this.doing === "leaving" && at(LEAVES.over)) this.doing = "gone";
    this.settleEnvelope(dt);
    for (const [i, head] of this.heads.entries()) this.turnHead(head, i, dt);
    this.jury.isPuzzled = this.refused !== null || (this.bid === CAT_PAID && this.sinceLanded > 0.5 && this.sinceLanded < 2.2);
    this.jury.watching = this.watched();
    this.jury.update(dt);
  }
  /** The beam is heavy and its hinge is good, so it goes too far, comes back, and thinks about it. */
  private weigh(dt: number): void {
    const { heavier } = this;
    const goal = heavier === null ? 0 : heavier === "cat" ? SCALE.tips : -SCALE.tips;
    for (let left = dt; left > 1e-6; left -= 1 / 120) {
      const step = Math.min(left, 1 / 120);
      this.swing += ((goal - this.lean) * SPRING.pulls - this.swing * (this.sway ? SPRING.slows : SPRING.slowsCalm)) * step;
      this.lean += this.swing * step;
      // The pans touch the ground before the beam can stand on its end.
      if (Math.abs(this.lean) < SCALE.tips + 0.09) continue;
      this.lean = Math.sign(this.lean) * (SCALE.tips + 0.09);
      this.swing *= -0.3;
    }
    this.hang();
  }
  private hang(): void {
    this.beam.rotation.z = this.lean;
    for (const [side, pan] of [[-1, this.pans.cat], [1, this.pans.envelope]] as const) {
      pan.position.set(SCALE.x + Math.cos(this.lean) * SCALE.arm * side, SCALE.high + Math.sin(this.lean) * SCALE.arm * side - SCALE.hangs, SCALE.z);
      pan.rotation.z = clamp(this.swing * 0.05, -0.16, 0.16) * this.sway;
    }
  }
  private refuse(refused: NonNullable<Scales["refused"]>, dt: number): void {
    const before = refused.since;
    refused.since += dt;
    const at = (moment: number) => before <= moment && refused.since > moment;
    if (at(REFUSED.purrs)) this.sounds.meow(1, 0.6);
    if (!at(REFUSED.slides)) return;
    this.refused = null;
    const i = this.grips.findIndex(({ object }) => object === refused.button);
    this.sounds.squeak(0.8);
    this.sendHome(i);
  }
  private sendHome(i: number): void {
    const { at, turn } = this.homes[i]!;
    const grip = this.grips[i]!;
    this.send(grip.object, at, { seconds: REFUSED.over - REFUSED.slides, hop: 0.22, turn, then: () => {
      this.sounds.tock(0);
      grip.enabled = this.doing === "weighing";
    } });
  }
  private go(at: (moment: number) => boolean): void {
    const { cat, box, since } = this;
    if (at(LEAVES.flies)) {
      this.sounds.boing(1, 1.1);
      this.sounds.thump(0.7);
      this.sounds.meow(1.4, 1.5);
      this.jury.jump();
      // Over everybody's heads, once round, and to the end of the queue.
      this.send(cat, QUEUE, { seconds: LEAVES.lands - LEAVES.flies, hop: 0.72, then: () => {
        this.sounds.impact(1.5, 4, "felt");
        this.sounds.tock(0);
      } });
    }
    const flight = clamp((since - LEAVES.flies) / (LEAVES.lands - LEAVES.flies), 0, 1);
    if (flight > 0 && flight < 1) cat.rotation.z = flight * Math.PI * 2 * this.sway;
    const landed = since - LEAVES.lands;
    cat.scale.y = landed > 0 && landed < 0.3 ? 1 - Math.sin((landed / 0.3) * Math.PI) * 0.28 * this.sway : 1;
    if (at(LEAVES.hops)) {
      const seat = new THREE.Vector3(BOX.x + seatX(FREE) * BOX.size, BOX.floor * BOX.size, BOX.z);
      this.send(this.envelope, seat, { seconds: 0.55, hop: 0.3, then: () => {
        this.box.attach(this.envelope);
        this.sounds.thump(0.6);
      } });
    }
    if (at(LEAVES.bell)) this.sounds.bell(0.6);
    if (at(LEAVES.goes)) this.sounds.creak(1.2);
    if (at(LEAVES.meow)) this.sounds.meow();
    const gone = clamp((since - LEAVES.goes) / (LEAVES.gone - LEAVES.goes), 0, 1);
    // Off the tray first, and then away down the line, swinging.
    box.position.set(this.boxAt.x, this.boxAt.y + 0.05 * smoothstep(0, 0.12, gone), this.boxAt.z - gone ** 2.2 * (ROPE_METRES - 1));
    box.rotation.x = Math.sin(gone * 14) * 0.07 * this.sway * smoothstep(0, 0.1, gone);
    box.visible = gone < 1;
  }
  /** The paper stands on what was paid for it, jumps when there is more, and hangs its head while it isn't enough. */
  private settleEnvelope(dt: number): void {
    const { envelope, sinceLanded, doing } = this;
    if (envelope.parent !== this.pans.envelope) return;
    const jump = sinceLanded < 0.3 && !this.refused ? Math.sin((sinceLanded / 0.3) * Math.PI) * 0.07 * this.sway : 0;
    envelope.position.y = this.bid * BUTTON.high + jump;
    const isSad = doing === "weighing" && this.heavier === "cat" && sinceLanded > 1;
    envelope.rotation.x = approach(envelope.rotation.x, isSad ? 0.2 : -0.1, 6, dt);
    envelope.rotation.y = approach(envelope.rotation.y, doing === "weighing" && this.heavier === null ? -0.75 : 0, 7, dt);
  }
  private turnHead(head: THREE.Object3D, i: number, dt: number): void {
    const { heavier, doing, since, time } = this;
    const isLast = i === 0;
    // Level: they look each other in the eye. Left behind, she looks after them, and then at whoever did that.
    const wanted = isLast
      ? doing === "weighing" ? (heavier === null ? 1.35 : this.refused ? 0 : 0.35) : since > LEAVES.hops && since < LEAVES.meow + 0.6 ? 1.5 : 0
      : since < LEAVES.goes || doing === "weighing" ? -0.75 : Math.sin(time * 0.6 + i * 2.1) * 0.2;
    head.rotation.y = approach(head.rotation.y, wanted, 9, dt);
    head.rotation.z = Math.sin(time * 0.9 + i * 1.3) * 0.05 + (this.refused && isLast ? 0.22 : 0);
  }
  private watched(): THREE.Vector3 | null {
    if (this.doing === "gone") return null;
    if (this.doing === "leaving") return this.since < LEAVES.hops ? this.cat.getWorldPosition(new THREE.Vector3()).applyMatrix4(this.group.matrixWorld.clone().invert()) : this.box.position;
    const carried = this.grips.findIndex(({ object, enabled }, i) => enabled && object.position.distanceTo(this.homes[i]!.at) > 0.06);
    return carried < 0 ? this.beam.position : this.grips[carried]!.object.position;
  }
  override dispose(): void {
    super.dispose();
    this.jury.dispose();
    for (const label of [this.name, this.queueSign]) label.dispose();
  }
}

interface Cat {
  body: THREE.Group;
  head: THREE.Object3D;
}
/** The one on the scales is bigger than those who sit already. */
const CAT_SIZE = 1.15;

/** Somebody has made it out of a wooden egg and a ball. It sits on y = 0 and faces +z, and its head turns. */
async function catOf(coat: string): Promise<Cat> {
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
