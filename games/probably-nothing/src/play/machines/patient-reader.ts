import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** Milliseconds, the box it had got to, and the letters it had found by then: what a real indexer said while it counted them. `indexers.json`, letters-101. */
export const RECORDED = [[401, 12_460_000, 0], [8617, 15_318_769, 5001], [17_631, 16_894_569, 10_001], [23_842, 18_075_889, 15_010], [29_361, 26_690_000, 25_771]] as const;
const [FIRST, LAST] = [RECORDED[0], RECORDED.at(-1)!];
const ANSWER = LAST[2].toLocaleString("en-US");

/** What it had read and found, this share of the way through. */
export function readBy(share: number): { boxes: number; letters: number } {
  const time = FIRST[0] + share * (LAST[0] - FIRST[0]);
  const next = Math.max(1, RECORDED.findIndex(([at]) => at >= time));
  const [from, to] = [RECORDED[next - 1]!, RECORDED[next]!];
  const part = clamp((time - from[0]) / (to[0] - from[0]), 0, 1);
  return { boxes: Math.round(from[1] + (to[1] - from[1]) * part) - FIRST[1], letters: Math.round(from[2] + (to[2] - from[2]) * part) };
}

const ASKERS = 3;
const COATS = ["#d2452f", "#4a82bd", "#57995a"] as const;
const PEG = { high: 0.262, x: -0.955, apart: 0.185, z: 0.185, shoulder: 0.135 };
/** Over the head of whoever holds it. */
const OVERHEAD = 0.105;
const CARD = { width: 0.182, height: 0.16, thick: 0.026 };
const WINDOW = { x: -0.8, z: -0.12, width: 0.62, height: 0.74, y: 0.47, across: 0.4, high: 0.24 };
const SLATS = 5;
const SLAT = WINDOW.high / SLATS;
const READER = { x: 0.385, z: -0.12, width: 1.0, bottom: 0.03, height: 0.58, depth: 0.26 };
const FRONT = READER.z + READER.depth / 2;
const TOP = READER.bottom + READER.height;
const REEL = { apart: 0.3, y: 0.84, full: 0.2, empty: 0.065, z: -0.13 };
/** The paper goes by along the bottom. */
const PAPER = { y: 0.105, z: FRONT + 0.026, half: 0.44, high: 0.098, boxes: 9 };
const SCREEN = { y: 0.25, width: 0.9, height: 0.13 };
const EYES = { y: 0.455, apart: 0.112, radius: 0.088, reach: 0.036 };
const FUNNEL = new THREE.Vector3(1.03, 0.4, 0.02);
const PILE = { x: -0.37, y: 0.13, z: 0.2, tilt: -0.5 };
/** Where the answers come out, next to whoever asks. */
const CHUTE = { x: -0.2, y: 0.25 };
/** The paper and the reels stay slow enough to be followed. */
const TRAVELS = { boxes: 26, turn: 15 };

/** Seconds for one of them to ask at the window: it goes there, the blind comes down, and goes up for the next. */
const ASKS = { every: 1.05, there: 0.3, bang: 0.42, back: 0.62, up: 0.72 };
/** Then their cards go on the pile, one after another. */
const GIVES = { first: ASKERS * ASKS.every + 0.15, next: 0.2, over: ASKERS * ASKS.every + 1.05 };
/** Seconds after the pile is in the funnel. What was asked is up there for long enough to be read. */
const READS = { asked: 0.35, from: 1.5, to: 5.4, writes: 5.6, knows: 6 };
/** Nobody waits any more. */
const TELLS = { first: 6.35, every: 0.42, goes: 0.17, home: 0.26 };
const LONELY = { looks: TELLS.first + ASKERS * TELLS.every + 0.55, over: TELLS.first + ASKERS * TELLS.every + 2.6 };
/** A figure that changes faster than this can't be read, and is drawn anew each time. */
const WRITES_EVERY = 0.17;

type Doing = "closed" | "refusing" | "asking" | "answering";
interface Asker {
  object: THREE.Object3D;
  arms: THREE.Object3D;
  card: THREE.Object3D;
  answer: THREE.Object3D;
}
const homeOf = (i: number) => new THREE.Vector3(PEG.x + i * PEG.apart, 0.002, PEG.z);
const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });
const cream = { background: "#fbeecb", ink: "#33241a" };

/** On the left a window that says no, on the right somebody who reads the whole notebook once and remembers what it said. */
export class PatientReader extends Machine {
  /** Told when the window has opened again, and there is nobody there. */
  onLonely: (() => void) | null = null;
  private doing: Doing = "closed";
  private since = 0;
  private time = 0;
  private readonly askers: Asker[];
  private readonly pile: THREE.Object3D;
  private readonly slats: THREE.Object3D[];
  private readonly limiter: THREE.Object3D;
  private readonly pupils: THREE.Object3D;
  private readonly lids: THREE.Object3D;
  private readonly reels: { object: THREE.Object3D; roll: THREE.Object3D }[];
  private readonly boxes: THREE.Object3D[];
  private readonly flag: THREE.Object3D;
  private readonly labels: { screen: Label; sign: Label; others: Label[] };
  private readonly grip: Grip;
  /** 0 is open and 1 is shut. */
  private blind = 0;
  private wokeUp = 0;
  private flagUp = 0;
  private writeIn = 0;
  private readonly isGentle: boolean;

  static async load(sounds: MachineSounds, isGentle: boolean): Promise<PatientReader> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const each = Array.from({ length: ASKERS }, (_, i) => i);
    const slat = (i: number) => new Workbench(`reader slat ${i}`).add("paint", board(WINDOW.across + 0.02, SLAT + 0.004, 0.014, 0.004), i % 2 ? PAINT.cream : PAINT.red, 0.4).glue();
    const paperBox = (i: number) => new Workbench(`paper box ${i}`).add("paint", board(0.062, 0.056, 0.014, 0.005), [PAINT.blue, PAINT.yellow, PAINT.green, PAINT.pink, PAINT.orange][i % 5], 0.1).glue();
    const card = (color: string) => new Workbench(`card ${color}`).add("paint", board(CARD.width, CARD.height, CARD.thick, 0.006), color, 0.1).glue();
    const string = new Workbench("string round the pile").add("knit", cord([[-0.105, -0.05, 0], [-0.088, -0.05, 0.062], [0, -0.052, 0.07], [0.088, -0.05, 0.062], [0.105, -0.05, 0]], 0.0065, 24), PAINT.red);
    const reel = () => new Workbench("reel");
    const spokes = reel().add("paint", put(lathed(0.032, 0.032, 0.075, 20, 0.006), 0, 0, 0.012, { tilt: Math.PI / 2 }), PAINT.red);
    for (let i = 0; i < 3; i++) spokes.add("paint", put(board(REEL.full * 2 + 0.03, 0.026, 0.012, 0.004), 0, 0, 0.044, { lean: (i * Math.PI) / 3 }), PAINT.red, 0.3);
    spokes.add("paint", put(plain(new THREE.TorusGeometry(REEL.full + 0.012, 0.011, 8, 44)), 0, 0, 0.044), PAINT.red).add("paint", put(lathed(REEL.full + 0.012, REEL.full + 0.012, 0.008, 44, 0.002), 0, 0, -0.036, { tilt: Math.PI / 2 }), "#a8432f");
    // One unit across, so that it can grow and shrink.
    const roll = reel().add("paint", put(lathed(1, 1, 0.062, 44, 0.004), 0, 0, 0, { tilt: Math.PI / 2 }), "#f7ead0", 0);
    for (const r of [0.55, 0.72, 0.88]) roll.add("matt", put(plain(new THREE.TorusGeometry(r, 0.012, 5, 44)), 0, 0, 0.031), "#cdb891");
    const flag = new Workbench("answer flag").add("wood", put(lathed(0.01, 0.01, 0.2, 10, 0.002), 0, 0.02, -0.012)).add("paint", put(cutOut(roundedShape(0.5, 0.27, 0.035), 0.014, 0.003), 0, 0.2, -0.007), PAINT.yellow, 0.1);
    const [frame, spoke, paper, up, tie, pupils, lids, limiter, slats, boxes, pegs, arms, cards, answers] = await Promise.all([
      frameShape(), spokes.glue(), roll.glue(), flag.glue(), string.glue(), pupilsShape(), lidsShape(), limiterShape(), Promise.all(Array.from({ length: SLATS }, (_, i) => slat(i))), Promise.all(Array.from({ length: PAPER.boxes }, (_, i) => paperBox(i))),
      Promise.all(each.map((i) => pegShape(COATS[i]!))), Promise.all(each.map((i) => armsShape(COATS[i]!))), Promise.all(each.map(() => card(PAINT.cream))), Promise.all(each.map(() => card(PAINT.yellow))),
    ]);
    return new PatientReader(sounds, isGentle, { frame, spoke, paper, up, tie, pupils, lids, limiter, slats, boxes, pegs, arms, cards, answers });
  }
  private constructor(sounds: MachineSounds, isGentle: boolean, made: Record<"frame" | "spoke" | "paper" | "up" | "tie" | "pupils" | "lids" | "limiter", THREE.Group> & Record<"slats" | "boxes" | "pegs" | "arms" | "cards" | "answers", THREE.Group[]>) {
    super(sounds);
    this.isGentle = isGentle;
    this.group.add(made.frame);
    this.slats = made.slats.map((slat) => this.moving(slat, WINDOW.x, 0, WINDOW.z + 0.012));
    this.limiter = this.moving(made.limiter, WINDOW.x, WINDOW.y - 0.015, WINDOW.z - 0.085);
    this.pupils = this.moving(made.pupils, READER.x, EYES.y, FRONT + 0.004);
    this.lids = this.moving(made.lids, READER.x, EYES.y + EYES.radius, FRONT + 0.004);
    this.reels = [-1, 1].map((side) => {
      const roll = made.paper.clone();
      const object = new THREE.Group().add(roll, side < 0 ? made.spoke : made.spoke.clone());
      return { object: this.moving(object, READER.x + side * REEL.apart, REEL.y, REEL.z), roll };
    });
    this.boxes = made.boxes.map((box) => this.moving(box, READER.x, PAPER.y, PAPER.z + 0.007));
    this.flag = this.moving(made.up, READER.x, 0, FRONT - 0.03);

    const label = (lines: TextLine[], [width, height]: readonly [number, number], on: THREE.Object3D, at: readonly [number, number, number], look: { background: string; ink: string } = cream) => {
      const drawn = new Label(lines, width, height, look, 0.16);
      drawn.mesh.position.set(...at);
      on.add(drawn.mesh);
      return drawn;
    };
    this.askers = made.pegs.map((peg, i) => {
      const [card, answer] = [made.cards[i]!, made.answers[i]!];
      const arms = made.arms[i]!;
      arms.position.y = PEG.shoulder;
      const object = this.moving(new THREE.Group().add(peg, arms), ...homeOf(i).toArray());
      return { object, arms, card: this.moving(card), answer: this.moving(answer) };
    });
    this.labels = {
      screen: label(this.words, [SCREEN.width - 0.03, SCREEN.height - 0.02], this.group, [READER.x, SCREEN.y, FRONT + 0.0125], { background: "#26302c", ink: "#ffd27a" }),
      sign: label([hand("ASK HERE", 80)], [0.52, 0.085], this.group, [WINDOW.x, 0.67, WINDOW.z + 0.036]),
      others: [
        ...this.askers.flatMap(({ card, answer }) => [
          label([hand("?", 126)], [CARD.width - 0.012, CARD.height - 0.014], card, [0, 0, CARD.thick / 2 + 0.001]),
          label([hand(ANSWER, 62)], [CARD.width - 0.012, CARD.height - 0.014], answer, [0, 0, CARD.thick / 2 + 0.001], { background: PAINT.yellow, ink: "#33241a" }),
        ]),
        label([hand(ANSWER, 160), hand("secret letters", 76)], [0.47, 0.245], this.flag, [0, 0.2, 0.0085], { background: PAINT.yellow, ink: "#33241a" }),
      ],
    };

    // Something is always there to take hold of, or hands wouldn't know where its middle is.
    this.pile = this.moving(new THREE.Group().add(made.tie), PILE.x, PILE.y, PILE.z);
    this.pile.quaternion.copy(turned(PILE.tilt));
    this.pile.visible = false;
    this.sockets.push({ id: "funnel", on: this.group, at: FUNNEL.clone().add(new THREE.Vector3(0, 0.27, 0)), turn: turned(-0.3), accepts: () => this.doing === "asking" });
    this.grip = { id: "questions", on: this.group, object: this.pile, radius: 0.15, enabled: false, verb: "carry", mass: 0.5, sockets: this.sockets, onDrop: (socket) => void (socket && this.swallow()) };
    this.grips.push(this.grip);
    this.place(0);
  }

  /** They ask at the window, one after another, and get nowhere. */
  open(): void {
    if (this.doing === "closed") this.begin("refusing");
  }
  private begin(doing: Doing): void {
    [this.doing, this.since] = [doing, 0];
    this.grip.enabled = doing === "asking";
  }
  get next(): Task | null {
    return this.grip.enabled ? { do: "carry", grip: this.grip, to: this.sockets[0] as Socket } : null;
  }
  /** The pile is in. */
  get isAsked(): boolean {
    return this.doing === "answering";
  }
  /** It has found out, and won't have to read it again. */
  get knows(): boolean {
    return this.isAsked && this.since >= READS.knows;
  }
  /** How many have their answer. */
  get answered(): number {
    return this.askers.filter(({ answer }) => answer.visible).length;
  }
  get isOver(): boolean {
    return this.isAsked && this.since >= LONELY.over;
  }
  finish(): void {
    this.begin("answering");
    this.since = LONELY.over;
    this.blind = this.wokeUp = this.flagUp = 1;
    this.pile.visible = false;
    for (const [i, { object, card, answer }] of this.askers.entries()) {
      for (const each of [object, card, answer]) this.stop(each);
      object.position.copy(homeOf(i));
      card.visible = false;
      answer.visible = true;
    }
    this.labels.screen.write(this.words);
    this.place(0);
  }

  private swallow(): void {
    this.begin("answering");
    this.sounds.tock(2);
    this.send(this.pile, FUNNEL.clone().add(new THREE.Vector3(0, 0.02, 0)), {
      seconds: 0.35, hop: 0.05, turn: turned(-1.4),
      then: () => {
        this.pile.visible = false;
        this.sounds.rattle(6, 0.4, "box");
      },
    });
  }
  /** How much of the notebook has been read, 0 to 1. It gets up speed, and it stops. */
  private get share(): number {
    return this.isAsked ? smoothstep(READS.from, READS.to, this.since) : 0;
  }
  /** What is written under the paper. */
  private get words(): TextLine[] {
    const { share } = this;
    if (share === 0) return [hand(this.isAsked ? "how many secret letters?" : "the whole notebook", 80)];
    return [hand(`${share === 1 ? "read once: " : ""}${readBy(share).boxes.toLocaleString("en-US")} boxes`, 80)];
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.doing === "refusing") this.refuse(at);
    if (this.doing === "answering") this.answer(at, dt);
    this.place(dt);
    this.moveBlind(dt);
    this.moveReader(dt);
  }
  private refuse(at: (moment: number) => boolean): void {
    for (const [i, { object, card }] of this.askers.entries()) {
      const start = i * ASKS.every;
      if (at(start + 0.01)) this.send(object, new THREE.Vector3(WINDOW.x, 0.002, WINDOW.z + 0.2), { seconds: ASKS.there, hop: 0.09 });
      if (at(start + ASKS.bang)) this.sounds.impact(0.5, 3, "box");
      if (at(start + ASKS.back)) this.send(object, homeOf(i), { seconds: 0.3, hop: 0.12 });
      if (at(start + ASKS.up) && i < ASKERS - 1) this.sounds.ratchet(0.5);
      if (at(GIVES.first + i * GIVES.next)) this.send(card, new THREE.Vector3((i - 1) * 0.008, 0, i * CARD.thick).applyQuaternion(turned(PILE.tilt)).add(this.pile.position), { seconds: 0.36, hop: 0.24, turn: turned(PILE.tilt, 0, (i - 1) * 0.07), then: () => {
        this.pile.visible = true;
        this.pile.attach(card);
        this.sounds.tock(i);
      } });
    }
    if (at(ASKS.bang + (ASKERS - 1) * ASKS.every)) this.labels.sign.write([hand("TOO MANY!", 80)]);
    if (at(GIVES.over)) this.begin("asking");
  }
  private answer(at: (moment: number) => boolean, dt: number): void {
    if (at(READS.asked)) this.labels.screen.write(this.words);
    if (at(READS.from)) this.sounds.creak(0.6);
    const { since, share } = this;
    if (since > READS.from && since < READS.to + WRITES_EVERY && (this.writeIn -= dt) <= 0) {
      this.writeIn = WRITES_EVERY;
      this.labels.screen.write(this.words);
      this.sounds.ratchet(share);
    }
    if (at(READS.writes)) this.sounds.pop(0.9);
    if (at(READS.knows)) this.sounds.bell(0.7);
    for (const [i, { object, answer }] of this.askers.entries()) {
      const start = TELLS.first + i * TELLS.every;
      if (at(start)) this.send(object, new THREE.Vector3(CHUTE.x - 0.13, 0.002, PEG.z), { seconds: TELLS.goes, hop: 0.1 });
      if (at(start + TELLS.goes)) {
        answer.visible = true;
        this.sounds.tock(i * 2 + 1);
        this.sounds.pop(1.2 + i * 0.15);
        this.send(object, homeOf(i), { seconds: TELLS.home, hop: 0.16 });
      }
    }
    if (at(LONELY.looks)) {
      this.sounds.ratchet(0.4);
      this.labels.sign.write([hand("NEXT?", 80)]);
      this.onLonely?.();
    }
  }

  /** What everybody holds is over their head, and the paper is where its reels are. */
  private place(dt: number): void {
    for (const [i, { object, arms, card, answer }] of this.askers.entries()) {
      const isTold = this.doing === "answering" && this.since > TELLS.first + i * TELLS.every;
      const sulks = this.doing !== "closed" && !isTold && !this.isMoving(object) && (this.doing !== "refusing" || this.since > i * ASKS.every + ASKS.back);
      const bounce = isTold && !this.isGentle ? Math.abs(Math.sin(this.time * 5 + i)) * 0.018 : 0;
      if (!this.isMoving(object)) object.position.y = 0.002 + bounce;
      object.rotation.x = approach(object.rotation.x, sulks ? 0.16 : 0, 6, dt);
      // Up while there is something to hold.
      arms.rotation.x = approach(arms.rotation.x, answer.visible || (card.parent === this.group && !this.isMoving(card)) ? 0 : 2.7, 12, dt);
      if (this.doing !== "answering") answer.visible = false;
      const overhead = object.position.y + PEG.high + OVERHEAD - 0.02;
      if (answer.visible) answer.position.set(object.position.x, overhead, object.position.z), answer.rotation.z = Math.sin(this.time * 2.4 + i * 2) * 0.05;
      if (card.parent === this.group && !this.isMoving(card)) card.position.set(object.position.x, overhead, object.position.z);
    }
    const { share } = this;
    for (const [i, { object, roll }] of this.reels.entries()) {
      // The same paper, so the one grows by as much as the other shrinks.
      const area = REEL.empty ** 2 + (REEL.full ** 2 - REEL.empty ** 2) * (i === 0 ? 1 - share : share);
      const across = Math.sqrt(area);
      roll.scale.set(across, across, 1);
      object.rotation.z = -share * TRAVELS.turn;
    }
    const apart = (PAPER.half * 2) / PAPER.boxes;
    for (const [i, box] of this.boxes.entries()) {
      const along = (((i + share * TRAVELS.boxes) % PAPER.boxes) + PAPER.boxes) % PAPER.boxes;
      box.position.x = READER.x - PAPER.half + (along + 0.5) * apart;
      box.scale.setScalar(clamp(Math.min(along + 0.5, PAPER.boxes - along - 0.5) * 1.6, 0.01, 1));
    }
  }
  private moveBlind(dt: number): void {
    const { doing, since } = this;
    const turn = since % ASKS.every;
    const isShut = doing === "refusing" ? since > ASKS.bang + (ASKERS - 1) * ASKS.every || (turn > ASKS.bang - 0.08 && turn < ASKS.up) : doing === "asking" || (doing === "answering" && since < LONELY.looks);
    this.blind = clamp(this.blind + ((isShut ? 1 : -1) * dt) / (isShut ? 0.09 : 0.3), 0, 1);
    const top = WINDOW.y + WINDOW.high / 2;
    for (const [i, slat] of this.slats.entries()) {
      slat.position.y = top - (i + 0.5) * SLAT + (1 - this.blind) * WINDOW.high;
      slat.visible = slat.position.y < top + SLAT * 0.45;
    }
    // Looks for somebody to say no to.
    const isLonely = doing === "answering" && since > LONELY.looks;
    this.limiter.rotation.y = approach(this.limiter.rotation.y, isLonely ? Math.sin((since - LONELY.looks) * 3.4) * 0.7 : 0.1, 9, dt);
  }
  private moveReader(dt: number): void {
    const { pupils, lids, share } = this;
    this.wokeUp = approach(this.wokeUp, this.isAsked ? 1 : 0, 9, dt);
    lids.scale.y = clamp(1 - this.wokeUp * 0.86, 0.02, 1);
    const isReading = share > 0 && share < 1;
    // Along the line from left to right, and then the next one. Afterwards it looks at whoever asks.
    const isTelling = this.knows && this.since < LONELY.looks;
    pupils.position.x = approach(pupils.position.x, READER.x + EYES.reach * (isReading ? ((this.time * 0.9) % 1) * 2 - 1 : isTelling ? -1 : 0), 14, dt);
    pupils.position.y = approach(pupils.position.y, EYES.y - EYES.reach * (isReading ? 0.9 : isTelling ? 0.5 : 0), 9, dt);
    this.flagUp = approach(this.flagUp, this.isAsked && this.since > READS.writes ? 1 : 0, 11, dt);
    this.flag.position.y = TOP - 0.36 + this.flagUp * 0.33;
    this.flag.visible = this.flagUp > 0.01;
  }
  override dispose(): void {
    super.dispose();
    for (const label of [this.labels.screen, this.labels.sign, ...this.labels.others]) label.dispose();
  }
}

/** The window, the box that the reader lives in with its funnel, and the little hatch between the two. */
function frameShape(): Promise<THREE.Group> {
  const bench = new Workbench("patient reader");
  // The window. Raw wood: it isn't finished either.
  const wall = roundedShape(WINDOW.width, WINDOW.height, 0.02);
  const [w, h, y] = [WINDOW.across / 2, WINDOW.high / 2, WINDOW.y - WINDOW.height / 2];
  wall.holes.push(new THREE.Path([[-w, y - h], [-w, y + h], [w, y + h], [w, y - h]].map(([x, up]) => new THREE.Vector2(x, up))));
  bench.add("wood", put(cutOut(wall, 0.036, 0.006), WINDOW.x, WINDOW.height / 2, WINDOW.z - 0.018));
  for (const side of [-1, 1]) bench.add("paint", put(board(0.036, WINDOW.high + 0.07, 0.03, 0.008), WINDOW.x + side * (w + 0.016), WINDOW.y, WINDOW.z + 0.024), PAINT.navy, 0.6).add("paint", put(board(WINDOW.across + 0.07, 0.036, 0.03, 0.008), WINDOW.x, WINDOW.y + side * (h + 0.016), WINDOW.z + 0.024), PAINT.navy, 0.6);
  bench.add("paint", put(board(WINDOW.across + 0.12, 0.024, 0.11, 0.008), WINDOW.x, WINDOW.y - h - 0.034, WINDOW.z + 0.062), PAINT.navy, 0.7);
  bench.add("matt", put(board(WINDOW.across + 0.08, WINDOW.high + 0.08, 0.012, 0.002), WINDOW.x, WINDOW.y, WINDOW.z - 0.18), "#241815");
  for (const side of [-1, 1]) bench.add("matt", put(board(0.012, WINDOW.high + 0.08, 0.16, 0.002), WINDOW.x + side * (w + 0.03), WINDOW.y, WINDOW.z - 0.1), "#2f211a").add("matt", put(board(WINDOW.across + 0.08, 0.012, 0.16, 0.002), WINDOW.x, WINDOW.y + side * (h + 0.03), WINDOW.z - 0.1), "#2f211a");
  // The reader's box.
  const { x, z, width, bottom, height, depth } = READER;
  bench.add("paint", put(board(width, height, depth, 0.035), x, bottom + height / 2, z), PAINT.teal, 0.5);
  for (const side of [-1, 1]) bench.add("wood", put(lathed(0.04, 0.032, 0.05, 18), x + side * (width / 2 - 0.09), 0.022, z + 0.05));
  bench.add("paint", put(board(width - 0.02, 0.115, 0.012, 0.004), x, PAPER.y, FRONT + 0.004), PAINT.navy, 0.4);
  bench.add("paper", put(board(PAPER.half * 2 + 0.04, PAPER.high - 0.006, 0.006, 0.001), x, PAPER.y, PAPER.z - 0.006), "#fff2d4");
  bench.add("paint", put(board(SCREEN.width, SCREEN.height, 0.012, 0.006), x, SCREEN.y, FRONT + 0.005), "#26302c", 0.2);
  for (const side of [-1, 1]) {
    // Two rollers that the paper turns round, and the paper on its way up to the reels.
    bench.add("paint", put(lathed(0.026, 0.026, PAPER.high + 0.03, 20, 0.005), x + side * (PAPER.half + 0.02), PAPER.y, PAPER.z + 0.002), PAINT.red, 0.3);
    bench.add("paper", put(board(0.007, 0.62, 0.052, 0.001), x + side * (width / 2 + 0.002), 0.45, REEL.z + 0.02, { lean: side * 0.012 }), "#fff2d4");
    bench.add("wood", put(board(0.05, REEL.y - TOP + 0.1, 0.03, 0.008), x + side * REEL.apart, (REEL.y + TOP) / 2 - 0.05, REEL.z - 0.062));
  }
  // A face: two eyes in big round glasses. What is in them moves by itself.
  for (const side of [-1, 1]) {
    bench.add("gloss", put(plain(new THREE.SphereGeometry(EYES.radius, 30, 20).scale(1, 1, 0.32)), x + side * EYES.apart, EYES.y, FRONT), "#fffaf0");
    bench.add("paint", put(plain(new THREE.TorusGeometry(EYES.radius + 0.008, 0.013, 10, 40)), x + side * EYES.apart, EYES.y, FRONT + 0.012), PAINT.red);
  }
  bench.add("paint", put(board(0.03, 0.016, 0.016, 0.005), x, EYES.y + 0.012, FRONT + 0.016), PAINT.red);
  bench.add("matt", put(plain(new THREE.TorusGeometry(0.03, 0.006, 6, 18, Math.PI)), x, EYES.y - 0.082, FRONT + 0.002, { lean: Math.PI }), "#1c3536");
  // The funnel, and the pipe that goes from it into the box.
  const funnel = new THREE.LatheGeometry([[0.036, 0], [0.038, 0.05], [0.13, 0.17], [0.138, 0.17], [0.138, 0.182], [0.124, 0.182], [0.03, 0.055]].map(([r, up]) => new THREE.Vector2(r, up)), 36);
  bench.add("paint", put(plain(funnel), FUNNEL.x, FUNNEL.y, FUNNEL.z), "#e0ad45").add("paint", put(plain(new THREE.TorusGeometry(0.133, 0.008, 8, 36)), FUNNEL.x, FUNNEL.y + 0.178, FUNNEL.z, { tilt: Math.PI / 2 }), "#f0c662");
  bench.add("paint", cord([[FUNNEL.x, FUNNEL.y + 0.02, FUNNEL.z], [FUNNEL.x, FUNNEL.y - 0.08, FUNNEL.z], [FUNNEL.x - 0.03, FUNNEL.y - 0.14, FUNNEL.z - 0.02], [x + width / 2 - 0.05, FUNNEL.y - 0.15, FUNNEL.z - 0.04]], 0.034, 26), "#c98a2c");
  // Where the answers come out, and a ledge for the pile.
  bench.add("paint", put(board(0.13, CHUTE.y + 0.07, 0.17, 0.016), CHUTE.x, (CHUTE.y + 0.07) / 2, z + 0.06), PAINT.yellow, 0.4).add("matt", put(board(0.096, 0.055, 0.01, 0.002), CHUTE.x, CHUTE.y, z + 0.144), "#241815").add("paint", put(board(0.12, 0.012, 0.07, 0.004), CHUTE.x, CHUTE.y - 0.042, z + 0.168), PAINT.red, 0.4);
  bench.add("paint", put(board(0.26, 0.05, 0.12, 0.01), PILE.x, 0.025, PILE.z + 0.045), PAINT.navy, 0.5);
  return bench.glue();
}

function pupilsShape(): Promise<THREE.Group> {
  const bench = new Workbench("reader's pupils");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.036, 20, 16).scale(1, 1.1, 0.5)), side * (EYES.apart - 0.008), 0, 0.021), "#17120f").add("gloss", put(plain(new THREE.SphereGeometry(0.011, 12, 10).scale(1, 1, 0.5)), side * (EYES.apart - 0.008) - 0.012, 0.014, 0.036), "#fffaf0");
  return bench.glue();
}
/** They hang from the top, which is the origin, and there is nothing to stay awake for. */
function lidsShape(): Promise<THREE.Group> {
  const bench = new Workbench("reader's lids");
  const { radius, apart } = EYES;
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(radius + 0.002, 30, 14, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(1, 1, 0.42)), side * apart, -radius, 0.004), "#3f9c9b", 0);
  return bench.glue();
}
/** Whoever is behind the window. All there is of him is two eyes and an eyebrow. */
function limiterShape(): Promise<THREE.Group> {
  const bench = new Workbench("limiter");
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.043, 20, 14).scale(1, 1, 0.5)), side * 0.052, 0, 0), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.018, 14, 10).scale(1, 1, 0.5)), side * 0.05, -0.004, 0.018), "#17120f");
  bench.add("felt", put(board(0.2, 0.024, 0.03, 0.008), 0, 0.043, 0.014, { lean: 0.03 }), "#4b3a30");
  return bench.glue();
}
/** A small one, of those that wait. */
function pegShape(coat: string): Promise<THREE.Group> {
  const bench = new Workbench(`asker ${coat}`);
  bench.add("paint", put(lathed(0.04, 0.062, 0.155, 24, 0.014), 0, 0.078, 0), coat, 0.3);
  bench.add("paint", put(plain(new THREE.SphereGeometry(0.057, 24, 16)), 0, 0.2, 0), "#dcae7c", 0);
  for (const side of [-1, 1]) {
    bench.add("gloss", put(plain(new THREE.SphereGeometry(0.0088, 12, 8).scale(1, 1.3, 0.6)), side * 0.02, 0.205, 0.053), "#17120f");
  }
  bench.add("matt", put(board(0.018, 0.004, 0.004, 0.001), 0, 0.184, 0.055), "#5b2c1e");
  return bench.glue();
}
/** To hold something up with. The shoulders are the origin. */
function armsShape(coat: string): Promise<THREE.Group> {
  const bench = new Workbench(`arms ${coat}`);
  for (const side of [-1, 1]) bench.add("paint", cord([[side * 0.045, -0.005, 0], [side * 0.076, 0.035, 0.005], [side * 0.07, 0.115, 0.002]], 0.0125, 10), coat);
  return bench.glue();
}
