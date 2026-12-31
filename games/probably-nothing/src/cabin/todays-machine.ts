import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Grip, Socket } from "../play/hands.ts";
import type { MachineSounds } from "../play/machines/machine.ts";
import { notesInOne } from "../../shared/indexer-toy.ts";
import { TODAY } from "../story/today-lines.ts";
import { Sheet } from "../collapse/wax.ts";
import { GOES, type TodaysQuestion } from "../together/todays-question.ts";
import { drawMarks, isOver, type Marks } from "../together/todays-result.ts";
import { scrap } from "../world/workshop.ts";
import { BUCKET, type Choice, DOOR, headBlock, jarPiece, Paper, paperMaterial, Pictures, sievePiece, SOCKETS } from "./indexer-toy-parts.ts";
import { drawChoice, drawWords } from "./indexer-toy-pictures.ts";
import { mostOn } from "./indexer-toy-wheels.ts";
import { type Body, makeBody, WoodenIndexer } from "./wooden-indexer.ts";

export interface TodaysEvents {
  /** The choices that have been tried so far, by their places. */
  tried(tries: readonly number[]): void;
  /** Resolves with what there is to say about it, or nothing. */
  show(): Promise<string>;
  keep(): Promise<string>;
}
interface Piece {
  grip: Extract<Grip, { verb: "carry" }>;
  object: THREE.Group;
  place: THREE.Matrix4;
  index: number;
  at: THREE.Vector3;
  is: "offered" | "going" | "in" | "eaten";
  size: number;
  /** Seconds until it pops up. */
  wait: number;
  heldFor: number;
}
interface Tag {
  paper: Paper;
  grip: Grip;
}

/** Four have to stand where three do otherwise. */
const ON_TRAY = { size: 0.86, apart: 0.1135, y: 0.042, z: 0.1 };
/** A piece let go of this soon, or this near to where it was, was only tapped, and goes in by itself. */
const TAPPED = { seconds: 0.35, metres: 0.045 };
/** Seconds that it looks before it says anything, that the number takes to go up, and that a right one is shown before it is counted. */
const TAKES = { reading: 1.5, counting: 2.2, calm: 0.7 };
/** Blocks a second that it looks as if it read then. */
const SPEED = 40_000;
const MOST_NOTES = 50;
const NOTES_A_SECOND = 20;
/** A card on the little door. */
const MARKS = { width: 0.078, height: 0.206, paper: { width: 78, height: 206 }, x: DOOR.x, y: DOOR.y + 0.106, z: 0.02 };
/** What is true is on the left, and what to do with it on the right. */
const TRUTH = { width: 0.302, height: 0.134, x: -0.071 };
const TAGS = { x: 0.158, width: 0.128, z: 0.119 };
/** Nobody has read it any sooner. */
const READ_FOR = 1.5;

/** The wooden indexer with today's question in it: four blocks, three goes, and then it counts what is really true. */
export class TodaysMachine extends WoodenIndexer {
  readonly question: TodaysQuestion;
  private readonly events: TodaysEvents;
  private readonly pictures: Pictures;
  private readonly pieces: Piece[];
  /** What always stands in it: the sieve and the jar. */
  private readonly fixed: Choice[];
  private readonly card: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly tags: Tag[];
  private phase: "choosing" | "reading" | "counting" | "over" = "choosing";
  private tries: number[];
  private count: number;
  private age = 0;
  private out = 0;
  private notes = 0;
  private unit = 1;
  private pointed = -1;

  static async load(sounds: MachineSounds, question: TodaysQuestion, had: { tries: readonly number[]; /** Boxes finished so far, this one too if it is. */ count: number }, events: TodaysEvents, { isCalm = false, isPhone = false } = {}): Promise<TodaysMachine> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const [body, sieve, jar, ...blocks] = await Promise.all([
      makeBody(), sievePiece({ picture: "posted", word: "Anything" }, 0), jarPiece("count"), ...question.choices.map(({ word, picture }, i) => headBlock(word, picture ? drawChoice(picture, word) : drawWords(word), i)),
    ]);
    return new TodaysMachine(sounds, question, had, events, { body, fixed: [sieve, jar], blocks }, isCalm, isPhone);
  }
  private constructor(sounds: MachineSounds, question: TodaysQuestion, { tries, count }: { tries: readonly number[]; count: number }, events: TodaysEvents, { body, fixed, blocks }: { body: Body; fixed: Choice[]; blocks: Choice[] }, isCalm: boolean, isPhone: boolean) {
    super(sounds, isCalm, body, TRUTH);
    [this.question, this.events, this.count, this.fixed] = [question, events, count, fixed];
    this.tries = [...tries];
    const [sieve, jar] = fixed as [Choice, Choice];
    this.moving(sieve.object).position.copy(SOCKETS[1]);
    this.moving(jar.object).position.copy(SOCKETS[2]);
    this.pictures = new Pictures([...fixed, ...blocks].map(({ picture }) => picture));
    this.moving(this.pictures.mesh);
    this.ask.write([{ text: question.about, size: 21, color: "#b3261c" }, { text: question.ask, size: 32 }], 7);
    this.flow.onEnd = (ending) => {
      if (ending === "jar") sounds.tock(Math.floor((this.flow.inJar / MOST_NOTES) * 14));
    };
    this.card = this.moving(new THREE.Mesh(new THREE.PlaneGeometry(MARKS.width, MARKS.height), paperMaterial(document.createElement("canvas"))), MARKS.x, MARKS.y, MARKS.z);
    this.card.rotation.z = 0.03;
    this.drawCard();

    const head: Socket = { id: "today-head", on: this.group, at: SOCKETS[0], accepts: (grip) => this.phase === "choosing" && this.pieces.some((piece) => piece.grip === grip) };
    this.sockets.push(head);
    const { isPieceFree } = this;
    this.pieces = blocks.map(({ object, place }, index) => {
      const isEaten = tries.includes(index) && index !== question.right;
      const at = new THREE.Vector3((index - (blocks.length - 1) / 2) * ON_TRAY.apart, ON_TRAY.y, ON_TRAY.z);
      const piece: Piece = {
        object: this.moving(object, at.x, at.y, at.z), place, index, at, is: isEaten ? "eaten" : "offered", size: 0, wait: 0.12 + index * 0.13, heldFor: 0,
        grip: {
          id: `today-${index}`, verb: "carry", on: this.group, object, radius: 0.055, mass: 0.15, madeOf: "wood", falls: true, sockets: [head],
          get enabled() {
            return isPieceFree(piece);
          },
          onDrop: (socket) => this.dropped(piece, socket),
        },
      };
      object.visible = false;
      return piece;
    });
    this.tags = (isPhone ? [[TODAY.show, 1, events.show] as const] : [[TODAY.show, 1, events.show] as const, [TODAY.keep, 0, events.keep] as const]).map(([text, row, act], i, all) => {
      const height = all.length === 1 ? 0.08 : 0.062;
      const paper = new Paper(TAGS.width, height, { paper: "#f2bd4a", edge: "#8a3a1c" });
      paper.write([{ text, size: 27 }], 7);
      const isThere = () => this.phase === "over" && this.isUp;
      this.moving(paper.mesh, TAGS.x, all.length === 1 ? 0.107 : 0.074 + row * 0.068, TAGS.z).visible = false;
      return {
        paper,
        grip: {
          id: `today-tag-${i}`, verb: "press", clicks: "key", on: this.group, object: paper.mesh, radius: 0.045,
          get enabled() {
            return isThere();
          },
          onPress: () => void act().then((said) => said && this.lip.write([{ text: said, size: 31 }], 4)),
        } satisfies Grip,
      };
    });
    this.grips.push(...this.pieces.map(({ grip }) => grip), ...this.tags.map(({ grip }) => grip));
    if (isOver(this.marks)) this.finish();
    else this.offer(tries.length > 0 ? this.hintFor(tries.at(-1)!) : TODAY.choose);
  }

  get marks(): Marks {
    return this.tries.map((index) => index === this.question.right);
  }
  get isAnswered(): boolean {
    return this.phase === "over";
  }
  private hintFor(index: number): string {
    return TODAY.again(this.question.choices[index]!.hint, GOES - this.tries.length);
  }
  /** Each go has a square on the card. */
  private drawCard(): void {
    const sheet = new Sheet({ ...MARKS.paper, scale: 3, seed: `marks ${this.tries.length}`, paper: "#fbf4e2" });
    drawMarks(sheet, this.marks, { x: 14, y: 12, size: 50, step: { x: 0, y: 64 } });
    const { material } = this.card;
    material.map!.dispose();
    material.map = material.emissiveMap = canvasTexture(sheet.canvas());
  }
  protected resize(size: number): void {
    for (const { grip } of this.pieces) grip.radius = 0.055 * size;
    for (const { grip } of this.tags) grip.radius = 0.045 * size;
  }

  // ---- Choosing ----

  private readonly isPieceFree = (piece: Piece): boolean => this.isUp && this.phase === "choosing" && piece.is === "offered" && piece.size > 0.8 && !this.pieces.some(({ is }) => is === "going");
  private get offered(): Piece[] {
    return this.pieces.filter(({ is }) => is === "offered");
  }
  /** One of four could only be lit up by telling, so nothing is until somebody points at it with the keys. */
  get breathing(): readonly Grip[] {
    const chosen = this.phase === "choosing" ? this.offered[this.pointed] : undefined;
    return chosen ? [chosen.grip] : [];
  }
  private offer(says: string): void {
    this.phase = "choosing";
    this.pointed = -1;
    this.lip.write([{ text: says, size: 31 }], 4);
  }
  private dropped(piece: Piece, socket: Socket | null): void {
    if (this.phase !== "choosing") return;
    const moved = this.group.worldToLocal(piece.object.getWorldPosition(new THREE.Vector3())).sub(piece.at);
    const isTap = piece.heldFor < TAPPED.seconds || Math.hypot(moved.x, moved.y) < TAPPED.metres;
    if (socket) this.put(piece);
    else if (isTap) this.goIn(piece);
    else this.send(piece.object, piece.at, { seconds: 0.3, hop: 0.02 });
  }
  private goIn(piece: Piece): void {
    piece.is = "going";
    this.sounds.pop(1.1);
    this.send(piece.object, SOCKETS[0], { seconds: this.isCalm ? 0.15 : 0.42, hop: 0.05, then: () => this.arrive(piece) });
  }
  /** It has come by itself. In a hand, the hand makes the sound of it. */
  private arrive(piece: Piece): void {
    this.sounds.impact(0.3, 3);
    this.put(piece);
  }
  private put(piece: Piece): void {
    this.stop(piece.object);
    this.group.attach(piece.object);
    piece.object.position.copy(SOCKETS[0]);
    piece.object.quaternion.identity();
    piece.is = "in";
    // The one that is only shown isn't a go.
    if (this.phase !== "choosing") return;
    this.phase = "reading";
    this.age = 0;
    this.tries.push(piece.index);
    this.events.tried(this.tries);
    this.lip.write([{ text: TODAY.reading, size: 31 }], 4);
    this.sounds.creak(0.8);
  }
  choose(place: number): void {
    const piece = this.pieces[place];
    if (piece && this.isPieceFree(piece)) this.goIn(piece);
  }
  back(): boolean {
    return false;
  }
  key({ key }: { key: string }): void {
    if (/^[1-4]$/.test(key)) return this.choose(Number(key) - 1);
    const { offered } = this;
    if (key === "ArrowRight") this.pointed = Math.min(offered.length - 1, this.pointed + 1);
    else if (key === "ArrowLeft") this.pointed = this.pointed < 0 ? offered.length - 1 : Math.max(0, this.pointed - 1);
    else if (["Enter", " ", "ArrowUp"].includes(key) && offered[this.pointed]) this.choose(offered[this.pointed]!.index);
  }
  pressed(aim: { x: number; y: number }, camera: THREE.PerspectiveCamera): boolean {
    if (!this.isUp || (this.phase === "over" && this.age < READ_FOR)) return true;
    return this.isUnder(aim, camera);
  }

  // ---- What came of it ----

  private judge(): void {
    this.drawCard();
    const piece = this.pieces[this.tries.at(-1)!]!;
    if (piece.index === this.question.right) return this.startCounting();
    this.sounds.boing();
    this.feed(piece);
    if (this.tries.length < GOES) return this.offer(this.hintFor(piece.index));
    this.startCounting();
    const right = this.pieces[this.question.right]!;
    right.is = "going";
    this.send(right.object, SOCKETS[0], { wait: 0.5, seconds: 0.5, hop: 0.05, then: () => this.arrive(right) });
  }
  /** Into the hungry bin with it. */
  private feed(piece: Piece): void {
    this.send(piece.object, new THREE.Vector3(BUCKET.x, BUCKET.base + BUCKET.high - 0.03, BUCKET.z), { seconds: this.isCalm ? 0.2 : 0.5, hop: 0.12, then: () => {
      piece.is = "eaten";
      this.sinceEaten = 0;
      this.sounds.pop(0.62);
    } });
  }
  private startCounting(): void {
    const { things, number } = this.question;
    this.phase = "counting";
    this.age = this.out = 0;
    this.unit = notesInOne(things);
    this.notes = Math.min(MOST_NOTES, Math.ceil(things / this.unit));
    this.wheels.use(number > mostOn(7) ? 11 : 7);
    this.lip.write([{ text: this.marks.at(-1) ? (things === 0 ? TODAY.nothing : TODAY.eachIs(this.unit)) : TODAY.shown, size: 31 }], 4);
  }
  private countOn(dt: number): void {
    const wanted = Math.min(this.notes, Math.floor(this.age * NOTES_A_SECOND));
    for (; this.out < wanted; this.out++) this.flow.emit(0, "jar");
    const t = clamp(this.age / (this.isCalm ? TAKES.calm : TAKES.counting), 0, 1);
    this.wheels.set(Math.floor(this.question.number * t * t * (3 - 2 * t)));
    if (t < 1 || this.out < this.notes || !this.flow.isQuiet || !this.wheels.isStill || dt === 0) return;
    this.count++;
    this.tellAll();
    this.sounds.bell(this.marks.at(-1) ? 0.8 : 0.35);
    if (this.marks.at(-1) && !this.isCalm) this.flow.jump();
  }
  private tellAll(): void {
    this.phase = "over";
    this.age = 0;
    this.slip.write([{ text: this.question.truth, size: 25 }], 9);
    this.lip.write([{ text: TODAY.opened(this.count), size: 31 }], 4);
  }
  /** Everything as somebody who has done it already left it. */
  private finish(): void {
    const { things, number, right } = this.question;
    for (const piece of this.pieces) piece.is = piece.index === right ? "in" : "eaten";
    this.pieces[right]!.object.position.copy(SOCKETS[0]);
    this.flow.fill(0, Math.min(MOST_NOTES, Math.ceil(things / notesInOne(things))));
    this.wheels.use(number > mostOn(7) ? 11 : 7);
    this.wheels.set(number);
    this.tellAll();
  }

  // ---- Every frame ----

  override update(dt: number): void {
    super.update(dt);
    this.age += dt;
    for (const piece of this.pieces) this.pop(piece, dt);
    this.pictures.glue(this.group, [...this.fixed, ...this.pieces]);
    if (this.phase === "reading" && this.age > (this.isCalm ? TAKES.calm : TAKES.reading)) this.judge();
    if (this.phase === "counting") this.countOn(dt);
    this.flow.update(dt);
    this.wheels.update(dt);
    const isReading = this.phase === "reading" || this.phase === "counting";
    this.moveBelt(dt, isReading, SPEED);
    this.turnReels(dt, isReading);
    this.swallowAndSay(dt, this.phase === "over");
    for (const { paper } of this.tags) paper.mesh.visible = this.phase === "over" && this.age > 0.3;
  }
  private pop(piece: Piece, dt: number): void {
    const { object } = piece;
    piece.wait -= dt;
    piece.heldFor = piece.is === "offered" && !this.isMoving(object) && object.position.distanceTo(piece.at) > 1e-4 ? piece.heldFor + dt : 0;
    const isOut = piece.is !== "eaten" && piece.wait <= 0;
    const goal = !isOut ? 0 : piece.is === "offered" ? ON_TRAY.size : 1;
    piece.size = this.isCalm ? goal : approach(piece.size, goal, 11, dt);
    object.visible = piece.size > 0.02;
    object.scale.setScalar(Math.max(1e-3, piece.size));
  }
  override dispose(): void {
    super.dispose();
    this.pictures.dispose();
    this.card.material.map!.dispose();
    this.card.material.dispose();
    scrap(this.card);
    for (const { paper } of this.tags) paper.dispose();
  }
}
