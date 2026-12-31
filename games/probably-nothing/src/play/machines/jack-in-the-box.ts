import * as THREE from "three";
import { approach, clamp } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { eggFront, face } from "../../world/face.ts";
import { board, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Task } from "../hands.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** Milliseconds, and the box it had got to by then: what a real indexer said while it read. `indexers.json`, letters-101. */
export const RECORDED = [[401, 12_460_000], [8617, 15_318_769], [17_631, 16_894_569], [23_842, 18_075_889], [29_361, 26_690_000]] as const;
/** How many boxes it had read, this share of the way through. */
export function boxesBy(share: number): number {
  const [first, last] = [RECORDED[0], RECORDED.at(-1)!];
  const time = first[0] + share * (last[0] - first[0]);
  const next = Math.max(1, RECORDED.findIndex(([at]) => at >= time));
  const [from, to] = [RECORDED[next - 1]!, RECORDED[next]!];
  return Math.round(from[1] + (to[1] - from[1]) * clamp((time - from[0]) / (to[0] - from[0]), 0, 1)) - first[1];
}

const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });
const CREAM = { background: "#fbeecb", ink: "#33241a" };
/** What they get. Nobody ever finds out what they had asked. */
const ANSWERS = ["7", "YES", "BLUE"] as const;
const COATS = [PAINT.red, PAINT.blue, PAINT.green] as const;
const PEG = { x: -0.98, apart: 0.24, z: 0.11, top: 0.29 };
const CARD = { width: 0.2, height: 0.15, thick: 0.026, over: 0.085 };
const WINDOW = { x: -0.74, z: -0.17, width: 0.66, height: 0.86, y: 0.6, across: 0.42, high: 0.2 };
const SLATS = 4;
const SLAT = WINDOW.high / SLATS;

const BOX = { x: 0.28, z: -0.04, width: 0.62, height: 0.56, depth: 0.44 };
const TOP = BOX.height + 0.02;
const FRONT = BOX.z + BOX.depth / 2;
const CRANK = { y: 0.33, radius: 0.13, z: FRONT + 0.05, knob: 0.048 };
/** The notebook lies beside it, and goes in at the side, a page at a time. */
const PAGES = { count: 8, x: 0.93, z: 0.04, width: 0.3, height: 0.036, depth: 0.26 };
const IN_AT = new THREE.Vector3(BOX.x + BOX.width / 2 - 0.12, 0.34, BOX.z);
const TUNE = [0, 2, 4, 2, 3, 5, 4, 2, 0, 1, 2, 7] as const;
/** How high the reader is above the box, asleep in it and out of it. */
const READER = { down: -0.33, up: 0.3, radius: 0.165 };
const COILS = 7;
/** Seconds after the last page is in. */
const POPS = { pops: 0.28, throws: 0.95, each: 0.16, flies: 0.55, opens: 2.6, over: 4.6 };
/** Somebody has shut the lid on it. */
const SHUT = { down: 0.16, again: 0.42 };

interface Asker {
  object: THREE.Object3D;
  question: THREE.Object3D;
  answer: THREE.Object3D;
}
const homeOf = (i: number) => new THREE.Vector3(PEG.x + i * PEG.apart, 0, PEG.z);
const overhead = (i: number) => homeOf(i).add(new THREE.Vector3(0, PEG.top + CARD.over, 0));

/** A box with a crank. One round winds a whole notebook in, and then out comes somebody who has read it. */
export class JackInTheBox extends Machine {
  /** Told when the window next to it opens, and there is nobody there. */
  onLonely: (() => void) | null = null;
  /** How often it has come out. */
  popped = 0;
  private readonly crank: THREE.Object3D;
  private readonly pages: THREE.Object3D[];
  private readonly lid: THREE.Object3D;
  private readonly reader: THREE.Object3D;
  private readonly coils: THREE.Object3D[];
  private readonly askers: Asker[];
  private readonly slats: THREE.Object3D[];
  private readonly clerk: THREE.Object3D;
  private readonly count: Label;
  private readonly sign: Label;
  private readonly labels: Label[];
  private turnedBy = 0;
  /** Seconds since the last page went in. Null: there is some left. */
  private since: number | null = null;
  /** Seconds since it came out last, and since the lid was shut on it. */
  private out = 9;
  private shut: number | null = null;
  private lidUp = 0;
  private blind = 1;
  private clapping = 9;
  private time = 0;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm: boolean): Promise<JackInTheBox> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const each = Array.from({ length: ANSWERS.length }, (_, i) => i);
    const card = (color: string) => new Workbench(`card ${color}`).add("paint", board(CARD.width, CARD.height, CARD.thick, 0.012), color, 0.1).glue();
    const crank = new Workbench("crank");
    crank.add("paint", put(lathed(0.05, 0.05, 0.05, 26, 0.01), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.cream, 0.3).add("paint", put(board(0.045, CRANK.radius, 0.028, 0.012), 0, CRANK.radius / 2, 0.02), PAINT.cream, 0.4);
    const knob = new Workbench("knob of the crank").add("paint", put(plain(new THREE.SphereGeometry(CRANK.knob, 26, 18)), 0, CRANK.radius, 0.06), PAINT.red, 0.3);
    const page = (i: number) => new Workbench(`page ${i}`).add("paper", board(PAGES.width, PAGES.height * 0.82, PAGES.depth, 0.01), "#fff6df").add("paint", put(board(PAGES.width + 0.006, PAGES.height * 0.3, PAGES.depth + 0.006, 0.004), 0, 0, 0), [PAINT.blue, PAINT.yellow, PAINT.green, PAINT.pink][i % 4], 0).glue();
    const lid = new Workbench("lid of the box").add("paint", put(board(BOX.width + 0.05, 0.05, BOX.depth + 0.05, 0.02), 0, 0.02, BOX.depth / 2), PAINT.yellow, 0.4).add("paint", put(plain(new THREE.SphereGeometry(0.035, 20, 14)), 0, 0.05, BOX.depth), PAINT.red, 0.2);
    const coil = () => new Workbench("coil").add("paint", plain(new THREE.TorusGeometry(0.075, 0.013, 8, 30).rotateX(Math.PI / 2)), PAINT.cream, 0).glue();
    const slat = (i: number) => new Workbench(`window slat ${i}`).add("paint", board(WINDOW.across + 0.02, SLAT + 0.004, 0.014, 0.004), i % 2 ? PAINT.cream : PAINT.red, 0.4).glue();
    const [still, wheel, ball, pages, top, reader, coils, pegs, questions, answers, slats, clerk] = await Promise.all([
      stillShape(), crank.glue(), knob.glue(), Promise.all(Array.from({ length: PAGES.count }, (_, i) => page(i))), lid.glue(), readerShape(), Promise.all(Array.from({ length: COILS }, coil)),
      Promise.all(each.map((i) => askerShape(COATS[i]!))), Promise.all(each.map(() => card(PAINT.cream))), Promise.all(each.map(() => card(PAINT.yellow))), Promise.all(Array.from({ length: SLATS }, (_, i) => slat(i))), clerkShape(),
    ]);
    return new JackInTheBox(sounds, isCalm, { still, wheel, ball, pages, top, reader, coils, pegs, questions, answers, slats, clerk });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, made: Record<"still" | "wheel" | "ball" | "top" | "reader" | "clerk", THREE.Group> & Record<"pages" | "coils" | "pegs" | "questions" | "answers" | "slats", THREE.Group[]>) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.group.add(made.still);
    this.crank = this.moving(made.wheel.add(made.ball), BOX.x, CRANK.y, CRANK.z);
    this.pages = made.pages.map((page) => this.moving(page));
    this.lid = this.moving(made.top, BOX.x, TOP, BOX.z - BOX.depth / 2);
    this.reader = this.moving(made.reader, BOX.x, 0, BOX.z);
    this.coils = made.coils.map((coil) => this.moving(coil, BOX.x, 0, BOX.z));
    this.slats = made.slats.map((slat) => this.moving(slat, WINDOW.x, 0, WINDOW.z + 0.012));
    this.clerk = this.moving(made.clerk, WINDOW.x, WINDOW.y - 0.01, WINDOW.z - 0.085);

    const label = (lines: TextLine[], [width, height]: readonly [number, number], on: THREE.Object3D, at: readonly [number, number, number], look: { background: string; ink: string } = CREAM) => {
      const drawn = new Label(lines, width, height, look, 0.18);
      drawn.mesh.position.set(...at);
      on.add(drawn.mesh);
      return drawn;
    };
    const onCard = (text: string, on: THREE.Object3D, background: string) => label([hand(text, 118)], [CARD.width - 0.024, CARD.height - 0.022], on, [0, 0, CARD.thick / 2 + 0.001], { background, ink: CREAM.ink });
    this.askers = made.pegs.map((peg, i) => ({ object: this.moving(peg, ...homeOf(i).toArray()), question: this.moving(made.questions[i]!, ...overhead(i).toArray()), answer: this.moving(made.answers[i]!) }));
    this.count = label(this.countWords, [0.6, 0.091], this.group, [BOX.x, 0.075, FRONT + 0.0135], { background: "#fbeecb", ink: "#7d1d16" });
    this.sign = label([hand("ONE AT A TIME", 78)], [0.56, 0.095], this.group, [WINDOW.x, 0.79, WINDOW.z + 0.036]);
    this.labels = [this.count, this.sign, ...this.askers.flatMap(({ question, answer }, i) => [onCard("?", question, CREAM.background), onCard(ANSWERS[i]!, answer, PAINT.yellow)])];

    this.grips.push(
      {
        id: "crank", on: this.group, object: made.ball, radius: 0.13, enabled: false, verb: "pull", springsBack: false, isTrack: true, byItself: 1.8,
        path: (t) => new THREE.Vector3(BOX.x + Math.sin(t * Math.PI * 2) * CRANK.radius, CRANK.y + Math.cos(t * Math.PI * 2) * CRANK.radius, CRANK.z + 0.06),
        onMove: (t) => this.wind(t),
        onDone: () => {
          this.count.write(this.countWords);
          this.since = 0;
        },
      },
      { id: "lid", on: this.group, object: this.lid, radius: 0.2, enabled: false, verb: "press", clicks: "quiet", onPress: () => this.shutLid() },
    );
    this.place(0);
  }
  private get countWords(): TextLine[] {
    // The hand would have to write it too small to be read.
    if (this.turnedBy === 0) return [{ text: "THE WHOLE NOTEBOOK", size: 67, weight: 500 }];
    return [hand(`${boxesBy(this.turnedBy).toLocaleString("en-US")} boxes`, 75)];
  }

  open(): void {
    this.grips[0]!.enabled = !this.isWound;
  }
  /** A note for every bit of the way, forwards or backwards. */
  private wind(t: number): void {
    const [before, now] = [this.turnedBy, t].map((share) => Math.min(TUNE.length - 1, Math.floor(share * TUNE.length))) as [number, number];
    this.turnedBy = t;
    if (before === now) return;
    this.sounds.tock(TUNE[now]);
    this.count.write(this.countWords);
  }
  private shutLid(): void {
    this.shut = 0;
    this.grips[1]!.enabled = false;
    this.sounds.impact(0.8, 2.6, "box");
  }
  private pop(): void {
    this.popped++;
    this.out = 0;
    this.sounds.boing(1, 0.8);
    this.sounds.pop(0.8);
  }
  get next(): Task | null {
    const [grip] = this.grips as [Grip];
    return grip.enabled ? { do: "pull", grip } : null;
  }
  /** All of it is in. */
  get isWound(): boolean {
    return this.since !== null;
  }
  /** How many have their answer. */
  get answered(): number {
    return this.askers.filter(({ answer }) => answer.visible && !this.isMoving(answer)).length;
  }
  get isOver(): boolean {
    return this.since !== null && this.since >= POPS.over;
  }
  applaud(): void {
    this.clapping = 0;
  }
  finish(): void {
    this.turnedBy = 1;
    this.count.write(this.countWords);
    this.since = POPS.over;
    this.shut = null;
    this.popped = Math.max(1, this.popped);
    this.out = 9;
    this.lidUp = 1;
    this.blind = 0;
    for (const grip of this.grips) grip.enabled = false;
    for (const [i, { question, answer }] of this.askers.entries()) {
      this.stop(answer);
      question.visible = false;
      answer.visible = true;
      answer.position.copy(overhead(i));
      answer.quaternion.identity();
    }
    this.place(0);
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.out += dt;
    this.clapping += dt;
    if (this.since !== null) {
      const before = this.since;
      this.since += dt;
      this.answer((moment) => before < moment && this.since! >= moment);
    }
    if (this.shut !== null && (this.shut += dt) > SHUT.again) {
      this.shut = null;
      this.grips[1]!.enabled = !this.isOver;
      this.pop();
    }
    this.place(dt);
  }
  private answer(at: (moment: number) => boolean): void {
    if (at(POPS.pops)) {
      this.pop();
      this.grips[1]!.enabled = true;
    }
    for (const [i, { question, answer }] of this.askers.entries()) {
      if (!at(POPS.throws + i * POPS.each)) continue;
      question.visible = false;
      answer.visible = true;
      answer.position.set(BOX.x - 0.1, TOP + READER.up, BOX.z + 0.12);
      this.send(answer, overhead(i), { seconds: POPS.flies, hop: 0.24, then: () => this.sounds.tock(i * 2 + 1) });
    }
    if (at(POPS.throws + ANSWERS.length * POPS.each + POPS.flies)) this.sounds.bell(0.6);
    if (at(POPS.opens)) {
      this.sounds.ratchet(0.4);
      this.sign.write([hand("NEXT?", 84)]);
      this.onLonely?.();
    }
  }
  private place(dt: number): void {
    const { since, turnedBy, time, sway } = this;
    this.crank.rotation.z = -turnedBy * Math.PI * 2;
    // The top page first. Whoever turns backwards gets it out again.
    for (const [i, page] of this.pages.entries()) {
      const part = clamp(turnedBy * PAGES.count - (PAGES.count - 1 - i), 0, 1);
      const lies = new THREE.Vector3(PAGES.x + Math.sin(i * 2.3) * 0.012, (i + 0.5) * PAGES.height, PAGES.z);
      page.visible = part < 1;
      page.position.lerpVectors(lies, IN_AT, part).y += Math.sin(part * Math.PI) * 0.1;
      page.rotation.set(0, Math.sin(i * 5) * 0.06, -part * 0.35);
      page.scale.setScalar(1 - part * 0.25);
    }
    // Shut, out, and swinging about until it has settled.
    const isOut = this.popped > 0 && this.shut === null;
    this.lidUp = approach(this.lidUp, isOut ? 1 : 0, isOut ? 26 : 1 / SHUT.down * 3, dt);
    const swings = sway * Math.exp(-this.out * 2.1);
    const up = READER.down + (READER.up - READER.down) * this.lidUp + Math.cos(this.out * 13) * -0.13 * swings * this.lidUp;
    const aside = Math.sin(this.out * 8) * 0.09 * swings * this.lidUp;
    this.lid.rotation.x = -this.lidUp * 1.95;
    // Something inside wants to get out.
    if (!isOut && turnedBy > 0.4 && since === null) this.lid.rotation.x = -Math.abs(Math.sin(turnedBy * 40)) * 0.05 * sway;
    this.reader.position.set(BOX.x + aside, TOP + up, BOX.z);
    this.reader.rotation.z = -aside * 2.2;
    for (const [i, coil] of this.coils.entries()) {
      const share = i / COILS;
      const from = TOP - 0.2;
      coil.position.set(BOX.x + aside * share ** 2, from + (this.reader.position.y - READER.radius * 0.7 - from) * share, BOX.z);
      coil.visible = this.lidUp > 0.3;
    }
    const claps = this.clapping < 2.4;
    for (const [i, { object, question, answer }] of this.askers.entries()) {
      const isGlad = answer.visible && !this.isMoving(answer);
      const hop = isGlad ? Math.abs(Math.sin(time * (claps ? 11 : 5) + i)) * (claps ? 0.06 : 0.02) * sway : 0;
      object.position.y = hop;
      object.rotation.y = approach(object.rotation.y, this.popped && !isGlad ? 0.7 : 0, 9, dt);
      question.position.y = overhead(i).y;
      if (!answer.visible || since === null) answer.visible = false;
      else if (isGlad) answer.position.y = overhead(i).y + hop;
    }
    const isLonely = since !== null && since > POPS.opens;
    this.blind = approach(this.blind, isLonely ? 0 : 1, 8, dt);
    const top = WINDOW.y + WINDOW.high / 2;
    for (const [i, slat] of this.slats.entries()) {
      slat.position.y = top - (i + 0.5) * SLAT + (1 - this.blind) * WINDOW.high;
      slat.visible = slat.position.y < top + SLAT * 0.45;
    }
    // Looks for somebody to say no to.
    this.clerk.rotation.y = approach(this.clerk.rotation.y, isLonely ? Math.sin((since - POPS.opens) * 3.4) * 0.7 : 0, 9, dt);
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
  }
}

/** The box, open at the top, and the window. */
function stillShape(): Promise<THREE.Group> {
  const bench = new Workbench("jack in the box");
  const { x, z, width, height, depth } = BOX;
  const wall = 0.035;
  for (const side of [-1, 1]) bench.add("paint", put(board(wall, height, depth, 0.014), x + side * (width / 2 - wall / 2), height / 2, z), PAINT.teal, 0.5).add("paint", put(board(width - 0.01, height, wall, 0.014), x, height / 2, z + side * (depth / 2 - wall / 2)), side > 0 ? PAINT.teal : PAINT.navy, 0.5);
  bench.add("matt", put(board(width - 0.04, 0.02, depth - 0.04, 0.004), x, 0.2, z), "#3a5560");
  for (const side of [-1, 1]) bench.add("paint", put(board(0.055, height + 0.02, 0.03, 0.012), x + side * (width / 2 - 0.02), height / 2 + 0.01, FRONT + 0.004), PAINT.yellow, 0.4);
  bench.add("paint", put(board(width + 0.03, 0.055, 0.03, 0.012), x, height - 0.012, FRONT + 0.004), PAINT.yellow, 0.4).add("paint", put(board(0.54, 0.1, 0.02, 0.012), x, 0.075, FRONT + 0.002), PAINT.cream, 0.3);
  // A round plate that the crank turns on.
  bench.add("paint", put(lathed(CRANK.radius + 0.055, CRANK.radius + 0.055, 0.02, 44, 0.006), x, CRANK.y, FRONT + 0.006, { tilt: Math.PI / 2 }), PAINT.orange, 0.4);
  // Where the pages go in.
  bench.add("paint", put(board(0.03, 0.2, 0.32, 0.012), x + width / 2 + 0.006, 0.36, z), PAINT.red, 0.4).add("matt", put(board(0.034, 0.13, 0.27, 0.006), x + width / 2 + 0.01, 0.36, z), "#3a5560");

  const front = roundedShape(WINDOW.width, WINDOW.height, 0.05);
  const [w, h, y] = [WINDOW.across / 2, WINDOW.high / 2, WINDOW.y - WINDOW.height / 2];
  front.holes.push(new THREE.Path([[-w, y - h], [-w, y + h], [w, y + h], [w, y - h]].map(([x, up]) => new THREE.Vector2(x, up))));
  bench.add("paint", put(cutOut(front, 0.036, 0.008), WINDOW.x, WINDOW.height / 2, WINDOW.z - 0.018), "#e9b0a0", 0.4);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.04, WINDOW.high + 0.075, 0.03, 0.01), WINDOW.x + side * (w + 0.016), WINDOW.y, WINDOW.z + 0.024), PAINT.navy, 0.5).add("paint", put(board(WINDOW.across + 0.075, 0.04, 0.03, 0.01), WINDOW.x, WINDOW.y + side * (h + 0.016), WINDOW.z + 0.024), PAINT.navy, 0.5);
  bench.add("matt", put(board(WINDOW.across + 0.08, WINDOW.high + 0.08, 0.012, 0.002), WINDOW.x, WINDOW.y, WINDOW.z - 0.18), "#4a3a52");
  return bench.glue();
}
/** Whoever is in the box. Round glasses, a bobble hat and a bow tie. Its middle is the origin. */
function readerShape(): Promise<THREE.Group> {
  const bench = new Workbench("reader");
  const r = READER.radius;
  bench.add("paint", plain(new THREE.SphereGeometry(r, 34, 24)), "#ffe2bd", 0);
  const front = eggFront(r, r, r);
  face(bench, "paint", { at: [0, 0, 0], width: r * 2, front });
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.TorusGeometry(0.055, 0.011, 10, 34)), side * 0.074, -0.02, front(0.074, -0.02) + 0.016, { turn: side * 0.3 }), PAINT.red, 0);
  bench.add("paint", put(board(0.034, 0.016, 0.014, 0.006), 0, -0.016, r + 0.016), PAINT.red, 0);
  bench.add("felt", put(plain(new THREE.SphereGeometry(r * 1.04, 28, 10, 0, Math.PI * 2, 0, Math.PI * 0.36)), 0, 0.012, 0, { tilt: -0.18 }), PAINT.blue).add("felt", put(plain(new THREE.SphereGeometry(0.045, 18, 12)), 0, r + 0.035, -0.03), PAINT.yellow);
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.045, 18, 12).scale(1.3, 0.8, 0.55)), side * 0.05, -r - 0.012, 0.07), PAINT.yellow, 0);
  return bench.glue();
}
/** Whoever is behind the window. All there is of him is two eyes and an eyebrow. */
function clerkShape(): Promise<THREE.Group> {
  const bench = new Workbench("clerk");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.05, 20, 14).scale(1, 1, 0.5)), side * 0.06, 0, 0), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.022, 14, 10).scale(1, 1, 0.5)), side * 0.056, -0.004, 0.021), "#2a1a1c");
  return bench.add("felt", put(board(0.22, 0.03, 0.03, 0.012), 0, 0.055, 0.014, { lean: 0.03 }), "#6b4a38").glue();
}
/** A small round one, of those that wait. */
function askerShape(coat: string): Promise<THREE.Group> {
  const bench = new Workbench(`asker ${coat}`);
  bench.add("paint", put(lathed(0.062, 0.082, 0.13, 26, 0.02), 0, 0.065, 0), coat, 0.3).add("paint", plain(new THREE.SphereGeometry(0.085, 26, 18).translate(0, 0.2, 0)), "#f2c89a", 0);
  return face(bench, "paint", { at: [0, 0.2, 0], width: 0.17, front: eggFront(0.085, 0.085, 0.085) }).glue();
}
