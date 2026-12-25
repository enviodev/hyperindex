import * as THREE from "three";
import { type Chapter, specFor } from "../../shared/chapters.ts";
import { generateIndexer } from "../../shared/generate.ts";
import { JAR_WORDS, notesInOne, sayable, STEP_WORDS, TOY_QUESTIONS, type ToyQuestion } from "../../shared/indexer-toy.ts";
import { blocksASecond } from "../../shared/speed.ts";
import type { IndexerProgress, IndexerSpec, Measure } from "../../shared/types.ts";
import { approach, clamp } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Grip, Socket } from "../play/hands.ts";
import type { MachineSounds } from "../play/machines/machine.ts";
import { fill, formatAnswer } from "../story/filled.ts";
import type { Line } from "../story/script.ts";
import { byWagon } from "./by-wagon.ts";
import { BELT, type Choice, contractBlock, DOOR, EYES, JAR, jarPiece, littleDoor, moth, Paper, PIECE, Pictures, sievePiece, SOCKETS, TRAY } from "./indexer-toy-parts.ts";
import { mostOn } from "./indexer-toy-wheels.ts";
import { type Body, makeBody, SIGN, WoodenIndexer } from "./wooden-indexer.ts";

/** What the toy needs to see of a run. */
export interface ToyRun {
  readonly spec: IndexerSpec;
  readonly progress: IndexerProgress;
  readonly settled: boolean;
}
export interface ToyPicks {
  contract: number;
  event: number;
  measure: number;
}
export interface ToyEvents<Run extends ToyRun> {
  /** All three are in. Starts the real thing. */
  build(picks: ToyPicks): Promise<Run>;
  /** The jar is full, the wheels stand still, and this is what they say. */
  answered(run: Run, isRight: boolean, picks: ToyPicks): void;
  /** They want to keep the machine that gave the right answer. Without this it isn't offered. */
  takeHome?(run: Run): void;
  /** What there is to say to those choices, with a place for the answer in it. */
  whyWrong(picks: ToyPicks): Line | undefined;
  /** What it asks or tells now, for whoever can't see its papers. */
  said?(text: string): void;
}
type Step = 0 | 1 | 2;
const KEYS = ["contract", "event", "measure"] as const;
/** Nobody cheers there: people lost their savings. */
const QUIET = ["peg", "halt", "weekend"];
/** Where the block that a right answer earns comes down: on the blocks of the belt, before the question. */
const HEAD = { at: new THREE.Vector3(0, BELT.y + BELT.size, 0.05), falls: 0.55, seconds: 0.42, high: 0.08 };

interface Piece {
  grip: Extract<Grip, { verb: "carry" }>;
  object: THREE.Group;
  /** Where its picture is glued on. */
  place: THREE.Matrix4;
  step: Step;
  index: number;
  /** For a sieve: whose. */
  contract: number;
  at: THREE.Vector3;
  /** Where it is: put away, on the tray, on its way in, or in. */
  is: "away" | "offered" | "going" | "in";
  size: number;
  /** Seconds until it may pop up. */
  wait: number;
  /** Seconds it has been away from its place, in a hand. */
  heldFor: number;
}

/** Seconds a wrong answer stays, for whoever is still reading why. */
const READ_FOR = 8;
/** A piece let go of this soon, or this near to where it was, was only tapped, and goes in by itself. */
const TAPPED = { seconds: 0.35, metres: 0.045 };
/** Notes a second out of its head: at least, at most, and seconds to get rid of what is left once it knows. */
const POUR = { slowest: 5, fastest: 17, catchUp: 1.4 };
/** However many wrong ones there were. */
const MOST_WRONG = 42;
/** However many had been before. */
const MOST_REFUSED = 16;
/** Seconds that the only one there is lies on the tray, before it goes in by itself. */
const ALONE = 0.8;
/** On the tray, sieves lean back: seen from above, the plate would hide the picture under it. */
const LEANT_BACK = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.15, 0, 0));
const UPRIGHT = new THREE.Quaternion();
const turnOnTray = ({ step }: Piece) => (step === 1 ? LEANT_BACK : UPRIGHT);
const SHEET = { width: 0.43, height: 0.66 };
/** On the last page behind the little door. */
const TAKE_HOME = { width: 0.24, height: 0.075, y: 0.21, says: "Take it home", went: "It's in your downloads" };

/**
 * A toy that is an indexer: blocks go by, a machine is picked, one kind of its notes falls through a sieve, and a
 * jar counts them. Three things to put in, and then it is a real run that pours.
 */
export class IndexerToy<Run extends ToyRun = ToyRun> extends WoodenIndexer {
  private readonly chapter: Chapter;
  private readonly question: ToyQuestion;
  private readonly events: ToyEvents<Run>;
  private readonly pieces: Piece[];
  private readonly pictures: Pictures;
  private readonly door: THREE.Group;
  private readonly moth: THREE.Group;
  private readonly takeHome = new Paper(TAKE_HOME.width, TAKE_HOME.height, { paper: "#efb52f", edge: "#33271d" }, 512);
  private readonly sheet = new Paper(SHEET.width, SHEET.height, { paper: "#fdf6e3", edge: "#b98a52" });
  private phase: "choosing" | "running" | "telling" | "over" = "choosing";
  private picks: Partial<ToyPicks> = {};
  private run: Run | null = null;
  /** It couldn't even start, and why. */
  private problem = "";
  private isDisposed = false;
  private isRight = false;
  /** Seconds of this phase. */
  private age = 0;
  /** About the pour: */
  private unit = 1;
  private out = 0;
  private wrongOut = 0;
  /** How far along it is, from 0 to 1. */
  private share = 0;
  private kept = 0;
  private landed = 0;
  private pourIn = 0;
  private wrongIn = 0;
  private blocksPerSecond = 0;
  private shown = 0;
  private written = "";
  private sinceTold = 0;
  private sinceTock = 9;
  private sinceDoorman = 9;
  private doorAt = 0;
  private page = -1;
  private pointed = -1;
  private aloneFor = 0;
  /** What has come down on its head, and since when. */
  private worn: { block: THREE.Object3D; age: number; onLanded: (() => void) | null } | null = null;

  static async load<Run extends ToyRun>(sounds: MachineSounds, chapter: Chapter, events: ToyEvents<Run>, isCalm = false): Promise<IndexerToy<Run>> {
    const question = TOY_QUESTIONS[chapter.id];
    if (!question || !chapter.question) throw new Error(`There is no toy for ${chapter.id}. Add its question to shared/indexer-toy.ts.`);
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const kinds = chapter.question.measures.map(({ measure }) => measure.kind);
    const [body, door, flying, blocks, sieves, jars] = await Promise.all([
      makeBody(), littleDoor(), moth(),
      Promise.all(question.blocks.map((block, i) => contractBlock(block, i))),
      Promise.all(question.blocks.flatMap((block, contract) => block.sieves.map(async (word, i) => ({ ...(await sievePiece(word, i)), contract, index: i })))),
      Promise.all(kinds.map((kind) => jarPiece(kind))),
    ]);
    const made = [
      ...blocks.map((block, index) => ({ ...block, index, step: 0 as Step, contract: index })), ...sieves.map((sieve) => ({ ...sieve, step: 1 as Step })), ...jars.map((jar, index) => ({ ...jar, index, step: 2 as Step, contract: -1 })),
    ];
    return new IndexerToy(sounds, isCalm, chapter, question, events, { body, door, flying, made });
  }
  private constructor(
    sounds: MachineSounds, isCalm: boolean, chapter: Chapter, question: ToyQuestion, events: ToyEvents<Run>,
    parts: { body: Body; door: THREE.Group; flying: THREE.Group; made: (Choice & { index: number; step: Step; contract: number })[] },
  ) {
    super(sounds, isCalm, parts.body);
    [this.chapter, this.question, this.events] = [chapter, question, events];
    this.door = this.moving(parts.door, DOOR.x - DOOR.width / 2, DOOR.y, DOOR.z);
    this.moth = this.moving(parts.flying);
    this.moth.visible = false;
    this.pictures = new Pictures(parts.made.map(({ picture }) => picture));
    this.moving(this.pictures.mesh);
    for (const object of [this.door, this.moth]) object.traverse((node) => (node.castShadow = false));
    this.flow.onEnd = (ending) => this.end(ending);
    this.moving(this.sheet.mesh, 0, 0.45, 0.02).visible = false;
    this.moving(this.takeHome.mesh, 0, TAKE_HOME.y, 0.028).visible = false;
    this.ask.write([{ text: question.ask, size: 42 }], 7);

    const socketsOf = SOCKETS.map((at, step): Socket => ({ id: `toy-${step}`, on: this.group, at, accepts: (grip) => this.pieces.some((piece) => piece.grip === grip && piece.step === step && this.isTurnOf(piece)) }));
    this.sockets.push(...socketsOf);
    this.pieces = parts.made.map(({ object, place, index, step, contract }) => {
      const { isPieceFree } = this;
      const piece: Piece = {
        object: this.moving(object), place, index, step, contract, at: new THREE.Vector3(), is: "away", size: 0, wait: 0, heldFor: 0,
        grip: {
          id: `toy-${KEYS[step]}-${step === 1 ? `${contract}.` : ""}${index}`, verb: "carry", on: this.group, object, radius: PIECE.width * 0.52, mass: 0.15, falls: true, sockets: [socketsOf[step]!],
          get enabled() {
            return isPieceFree(piece);
          },
          onDrop: (socket) => this.dropped(piece, socket),
        },
      };
      object.visible = false;
      return piece;
    });
    this.grips.push(...this.pieces.map(({ grip }) => grip));
    const isUp = () => this.isUp;
    this.grips.push({
      id: "toy-door", verb: "press", on: this.group, object: this.door, radius: 0.055,
      get enabled() {
        return isUp();
      },
      onPress: () => this.turnPage(),
    });
    const isOffered = () => this.takeHome.mesh.visible;
    this.grips.push({
      id: "toy-take-home", verb: "press", on: this.group, object: this.takeHome.mesh, radius: 0.09,
      get enabled() {
        return isOffered();
      },
      onPress: () => {
        this.takeHome.write([{ text: TAKE_HOME.went, size: 24 }], 6);
        this.events.takeHome!(this.run!);
      },
    });
    this.offer();
  }

  /** For the block that comes down on its head. */
  protected override get higher(): number {
    return HEAD.high * Math.min(1, (this.worn?.age ?? 0) / HEAD.seconds);
  }
  protected resize(size: number): void {
    for (const piece of this.pieces) piece.grip.radius = PIECE.width * 0.52 * size;
    this.grips.at(-2)!.radius = 0.055 * size;
    this.grips.at(-1)!.radius = 0.09 * size;
  }

  // ---- Choosing ----

  private get step(): Step {
    return this.picks.contract === undefined ? 0 : this.picks.event === undefined ? 1 : 2;
  }
  private isTurnOf(piece: Piece): boolean {
    return this.phase === "choosing" && (piece.is === "in" || (piece.step === this.step && (piece.step !== 1 || piece.contract === this.picks.contract)));
  }
  /** Not while another is on its way in: there is only one place for the two of them. */
  private readonly isPieceFree = (piece: Piece): boolean => this.isUp && this.page < 0 && this.phase === "choosing" && !this.pieces.some(({ is }) => is === "going") && (piece.is === "in" || (piece.is === "offered" && piece.size > 0.8));
  private get offered(): Piece[] {
    return this.pieces.filter(({ is }) => is === "offered");
  }
  /** What to do next, for hands to light up. */
  get breathing(): readonly Grip[] {
    if (this.page >= 0 || this.phase !== "choosing") return [];
    const { offered } = this;
    const chosen = offered[this.pointed];
    return (chosen ? [chosen] : offered).map(({ grip }) => grip);
  }
  /** Puts out what there is to choose from now, and puts the rest away. */
  private offer(): void {
    const turn = this.pieces.filter((piece) => piece.is !== "in" && this.isTurnOf(piece));
    this.pointed = -1;
    for (const piece of this.pieces) {
      if (piece.is === "in") continue;
      const place = turn.indexOf(piece);
      if (place < 0) {
        piece.is = "away";
        continue;
      }
      this.stop(piece.object);
      piece.is = "offered";
      piece.wait = 0.12 + place * 0.13;
      piece.size = 0;
      piece.at.set((place - (turn.length - 1) / 2) * (turn.length < 3 ? 0.18 : TRAY.apart), TRAY.y + (piece.step === 2 ? 0.012 : 0), TRAY.z);
      this.group.add(piece.object);
      piece.object.position.copy(piece.at);
      piece.object.quaternion.copy(turnOnTray(piece));
    }
    this.aloneFor = 0;
    this.lip.write([{ text: this.isOnlyOne(this.step) ? "There's only one. In it goes!" : `${this.step + 1}.  ${STEP_WORDS[this.step]}`, size: 33 }], 4);
    this.events.said?.(`${STEP_WORDS[this.step]} ${turn.map((piece, i) => `${i + 1}: ${this.wordOn(piece)}.`).join(" ")}`);
  }
  private wordOn({ step, index, contract }: Piece): string {
    const { blocks } = this.question;
    if (step === 2) return JAR_WORDS[this.chapter.question!.measures[index]!.measure.kind];
    return step === 0 ? blocks[index]!.word : blocks[contract]!.sieves[index]!.word;
  }
  /** Then there is nothing to choose. */
  private isOnlyOne(step: Step): boolean {
    const { blocks } = this.question;
    return step === 0 ? blocks.length === 1 : step === 1 && blocks[this.picks.contract!]!.sieves.length === 1;
  }
  private dropped(piece: Piece, socket: Socket | null): void {
    if (this.phase !== "choosing") return;
    const wasIn = piece.is === "in";
    const moved = this.group.worldToLocal(piece.object.getWorldPosition(new THREE.Vector3())).sub(wasIn ? SOCKETS[piece.step] : piece.at);
    const isTap = piece.heldFor < TAPPED.seconds || Math.hypot(moved.x, moved.y) < TAPPED.metres;
    piece.heldFor = 0;
    if (wasIn && (isTap || !socket)) return this.takeOut(piece.step);
    if (socket) this.put(piece);
    else if (isTap) this.goIn(piece);
    else this.send(piece.object, piece.at, { seconds: 0.3, hop: 0.02, turn: turnOnTray(piece) });
  }
  /** It hops in by itself. */
  private goIn(piece: Piece): void {
    piece.is = "going";
    this.sounds.pop(1.1);
    this.send(piece.object, SOCKETS[piece.step], { seconds: this.isCalm ? 0.15 : 0.42, hop: 0.05, then: () => (this.isTurnOf(piece) ? this.put(piece) : (piece.is = "away")) });
  }
  private put(piece: Piece): void {
    const { step, index } = piece;
    this.stop(piece.object);
    this.group.attach(piece.object);
    piece.object.position.copy(SOCKETS[step]);
    piece.object.quaternion.identity();
    piece.is = "in";
    if (this.picks[KEYS[step]] === index) return;
    this.picks[KEYS[step]] = index;
    this.sounds.impact(0.3, 3);
    this.sounds.tock(step * 2);
    if (step === 0) this.showNotes();
    if (KEYS.every((key) => this.picks[key] !== undefined)) return void this.start(this.picks as ToyPicks);
    this.offer();
  }
  private showNotes(): void {
    this.flow.show(this.question.blocks[this.picks.contract!]!.found.filter((found) => found > 0).length);
  }
  /** Takes those out. A sieve goes with its machine: no other has notes of those kinds. The jar would do for any. */
  private takeOut(...steps: Step[]): void {
    const from = Math.min(...steps);
    for (const piece of this.pieces) {
      if (piece.is !== "in" || !(steps.includes(piece.step) || (from === 0 && piece.step === 1))) continue;
      piece.is = "away";
      delete this.picks[KEYS[piece.step]];
    }
    if (from === 0) this.flow.takeBack();
    this.sounds.boing();
    this.offer();
  }
  /** Chooses one of those on the tray, counted from the left. */
  choose(place: number): void {
    const piece = this.offered[place];
    if (piece && this.isPieceFree(piece)) this.goIn(piece);
  }
  /** Escape. True if that was a step back, and it isn't put down yet. */
  back(): boolean {
    if (this.page >= 0) {
      this.closeDoor();
      return true;
    }
    if (this.phase !== "choosing" || this.step === 0) return false;
    // The only one there is would hop straight back in.
    const last = ([1, 0] as const).find((step) => step < this.step && !this.isOnlyOne(step));
    if (last === undefined) return false;
    this.takeOut(last);
    return true;
  }
  key({ key }: { key: string }): void {
    if (this.page >= 0 && ["Enter", " ", "ArrowRight"].includes(key)) return this.turnPage();
    if (key === "Backspace") return void this.back();
    if (key.toLowerCase() === "c") return this.turnPage();
    if (this.phase === "telling" && this.sinceTold > 1 && ["Enter", " "].includes(key)) return this.again();
    if (/^[1-9]$/.test(key)) return this.choose(Number(key) - 1);
    const count = this.offered.length;
    if (count === 0) return;
    if (key === "ArrowRight") this.pointed = Math.min(count - 1, this.pointed + 1);
    else if (key === "ArrowLeft") this.pointed = this.pointed < 0 ? count - 1 : Math.max(0, this.pointed - 1);
    else if (["Enter", " ", "ArrowUp"].includes(key) && this.pointed >= 0) this.choose(this.pointed);
  }
  /** A press on nothing in particular. False: they want to put it down. */
  pressed(aim: { x: number; y: number }, camera: THREE.PerspectiveCamera): boolean {
    if (!this.isUp) return true;
    if (this.page >= 0) this.turnPage();
    else if (this.phase === "telling" && this.sinceTold > 1.2) this.again();
    else if (this.phase !== "telling") return this.phase !== "over" && this.isUnder(aim, camera);
    return true;
  }

  // ---- Running ----

  private get measure(): Measure["kind"] {
    return this.chapter.question!.measures[this.picks.measure ?? 0]!.measure.kind;
  }
  /** As the recordings have it: how many there are, and how many of those are to be in the jar. */
  private get expected(): { found: number; kept: number } {
    const { contract = 0, event = 0 } = this.picks;
    const { found, different } = this.question.blocks[contract]!;
    return { found: found[event]!, kept: (this.measure === "unique" ? different : found)[event]! };
  }
  private async start(picks: ToyPicks): Promise<void> {
    this.phase = "running";
    for (const piece of this.offered) piece.is = "away";
    this.age = this.out = this.wrongOut = this.share = this.kept = this.landed = this.shown = this.pourIn = this.wrongIn = this.blocksPerSecond = 0;
    this.run = null;
    this.problem = this.written = "";
    this.unit = notesInOne(this.expected.kept);
    this.wheels.use(this.measure === "sum" ? 11 : 7);
    this.wheels.set(0);
    // Only of those: there can be far more of the others than would fit on the ramp.
    this.lip.write([{ text: this.expected.found === 0 ? "Here they come..." : this.unit === 1 ? "Each one in the jar is one real note" : `Each one in the jar is ${this.unit.toLocaleString("en-US")} real notes`, size: 31 }], 4);
    // The one that was waiting for it is the first.
    this.out = this.kept = this.flow.release(picks.event);
    this.sounds.creak(0.8);
    try {
      const run = await this.events.build({ ...picks });
      this.run = run;
    } catch (error) {
      this.problem = (error as Error).message;
    }
  }
  /** Wooden notes for the jar that ought to have come out by now, and those that somebody there won't let in. */
  private get dueIn(): { kept: number; refused: number } {
    if (!this.run) return { kept: 0, refused: 0 };
    const { settled, progress: { events, answer } } = this.run;
    const real = this.measure === "unique" ? Number(answer) : events;
    const kept = Math.min(60, settled && events > 0 ? Math.max(1, Math.round(real / this.unit)) : Math.floor(real / this.unit));
    const refused = Math.min(MOST_REFUSED, Math.ceil((events - real) / this.unit));
    return { kept, refused: settled ? refused : Math.min(refused, Math.floor(MOST_REFUSED * this.share)) };
  }
  private get due(): number {
    const { kept, refused } = this.dueIn;
    return kept + refused;
  }
  private pour(dt: number): void {
    const { run, picks } = this;
    if (!run || picks.event === undefined || picks.contract === undefined) return;
    const { settled, progress } = run;
    this.share = settled ? 1 : clamp(progress.events / Math.max(1, this.expected.found), 0, 1);
    const { dueIn, due } = this;
    const behind = due - this.out;
    this.pourIn -= dt;
    if (behind > 0 && this.pourIn <= 0) {
      this.pourIn = 1 / clamp(Math.max(behind * 1.5, settled ? behind / POUR.catchUp : 0), POUR.slowest, POUR.fastest * 2);
      this.out++;
      const isKept = this.kept < Math.max(1, Math.round((this.out * dueIn.kept) / due));
      if (isKept) this.kept++;
      this.flow.emit(picks.event, isKept ? "jar" : "refused", { size: this.measure === "sum" ? 0.75 + ((this.out * 0.618) % 1) * 0.5 : 1 });
    }
    // The other notes of the same machine come out in between, as many as there really were, up to a point.
    const others = this.question.blocks[picks.contract]!.found.map((found, kind) => (kind === picks.event ? 0 : found / this.unit));
    const all = others.reduce((sum, one) => sum + one, 0);
    const wrong = Math.min(MOST_WRONG, Math.ceil(all));
    const wanted = Math.min(wrong, Math.ceil(wrong * Math.max(due > 0 ? this.share * (this.out / due) : 0, Math.min(0.3, this.age * 0.08))));
    this.wrongIn -= dt;
    if (this.wrongOut < wanted && this.wrongIn <= 0 && all > 0) {
      this.wrongIn = 1 / clamp((wanted - this.wrongOut) * 2, 3, POUR.fastest);
      let pick = ((this.wrongOut * 0.618 + 0.3) % 1) * all;
      const kind = others.findIndex((one) => (pick -= one) < 0);
      this.wrongOut++;
      this.flow.emit(Math.max(0, kind), "bucket");
    }
  }
  private end(ending: "jar" | "bucket" | "refused"): void {
    if (ending === "bucket") {
      if (this.sinceEaten > 0.16) this.sounds.pop(0.62);
      this.sinceEaten = 0;
      return;
    }
    this.landed++;
    if (ending === "refused") this.sinceDoorman = 0;
    if (this.sinceTock > 0.07) {
      this.sinceTock = 0;
      if (ending === "jar") this.sounds.tock(Math.floor((this.flow.inJar / 50) * 14));
      else this.sounds.boing();
    }
  }
  /** What the wheels are to say, in whole ones. */
  private get wholeAnswer(): number {
    const { spec, progress } = this.run!;
    const { measure } = spec;
    return Number(measure.kind === "sum" ? progress.answer.slice(0, -measure.decimals) || "0" : progress.answer);
  }
  private countUp(dt: number): void {
    const { run, wheels } = this;
    if (!run) return;
    const whole = this.wholeAnswer;
    const isIn = run.settled && this.landed >= this.due;
    const goal = isIn ? whole : this.due > 0 ? whole * Math.min(1, this.landed / this.due) : 0;
    this.shown = isIn && Math.abs(goal - this.shown) <= Math.max(1, goal * 0.002) ? goal : Math.max(this.shown, approach(this.shown, goal, 7, dt));
    wheels.set(Math.floor(this.shown));
  }
  private runOn(dt: number): void {
    const { run, problem } = this;
    if (problem) return this.fail(problem);
    if (!run) return;
    const { progress, settled } = run;
    if (progress.status === "failed") return this.fail(progress.error ?? "It gave no reason.");
    if (progress.elapsed > 0 && progress.block > progress.startBlock && this.phase === "running") this.blocksPerSecond = blocksASecond(progress);
    this.pour(dt);
    this.countUp(dt);
    if (this.phase !== "running") return;
    if (this.blocksPerSecond === 0 && this.age > 0.9) this.say([{ text: "Reading and reading...", size: 37 }]);
    if (this.blocksPerSecond > 0) this.say([{ text: settled ? `It read ${sayable(this.blocksPerSecond)} boxes a second!` : `Reading ${sayable(this.blocksPerSecond)} boxes a second...`, size: 37 }]);
    if (settled && this.out >= this.due && this.flow.isQuiet && this.wheels.value >= Math.min(this.wholeAnswer, mostOn(this.measure === "sum" ? 11 : 7)) && this.wheels.isStill && this.age > 1.6) this.tell(run);
  }
  /** Only what is new, and not more than twice a second. */
  private say(parts: Parameters<Paper["write"]>[0]): void {
    const text = JSON.stringify(parts);
    if (text === this.written || (this.written && this.phase === "running" && this.sinceTold < 0.5)) return;
    this.written = text;
    this.sinceTold = 0;
    this.slip.write(parts, 12);
  }
  private fail(why: string): void {
    this.phase = "telling";
    this.isRight = false;
    this.say([{ text: "It stopped. That's not your fault.", size: 31 }, { text: "Tap it, and it tries again.", size: 31, color: "#14494b" }]);
    this.events.said?.("It stopped. That's not your fault. Press Enter, and it tries again.");
    console.warn(`The indexer stopped: ${why}`);
    this.sinceTold = 0;
    this.sounds.boing();
  }
  private tell(run: Run): void {
    const { chapter, sounds } = this;
    const picks = this.picks as ToyPicks;
    const { answer } = chapter.question!;
    const { measure } = run.spec;
    this.isRight = KEYS.every((key) => picks[key] === answer[key]);
    this.phase = this.isRight ? "over" : "telling";
    const said = formatAnswer(run.progress.answer, measure.kind === "sum" ? measure.decimals : 0);
    const speed = { text: `It read ${sayable(this.blocksPerSecond)} boxes a second.`, size: this.isRight ? 37 : 22, color: "#14494b" };
    if (this.isRight) {
      const wagon = byWagon(run);
      this.say([speed, ...(wagon ? [{ text: wagon, size: 27 }] : [])]);
      if (QUIET.includes(chapter.id)) sounds.bell(0.35);
      else {
        sounds.bell(0.8);
        if (!this.isCalm) this.flow.jump();
      }
    } else {
      const line = this.events.whyWrong(picks);
      const why = line ? fill(line, said.length > 24 ? "Far too many" : said)[1] : `${said}. That isn't what was asked.`;
      this.say([{ text: why, size: 31 }, speed]);
      this.events.said?.(why);
      sounds.boing();
      this.moth.visible = run.progress.events === 0;
      if (this.moth.visible) this.lip.write([{ text: "No notes at all", size: 33 }], 4);
    }
    this.sinceTold = 0;
    this.events.answered(run, this.isRight, picks);
  }
  private get hasFailed(): boolean {
    return this.problem !== "" || this.run?.progress.status === "failed";
  }
  /** Out with whatever was wrong, and once more. What was right stays in, and all of it does if it only stopped. */
  private again(): void {
    if (this.phase !== "telling") return;
    if (this.hasFailed) {
      this.flow.empty();
      return void this.start(this.picks as ToyPicks);
    }
    const { answer } = this.chapter.question!;
    const wrong = ([0, 1, 2] as const).filter((step) => this.picks[KEYS[step]] !== answer[KEYS[step]]);
    this.phase = "choosing";
    this.run = null;
    this.problem = "";
    this.moth.visible = false;
    this.flow.empty();
    this.wheels.use(7);
    this.wheels.set(0);
    this.shown = 0;
    this.takeOut(...wrong);
    if (this.picks.contract !== undefined) this.showNotes();
  }
  /** Drops the block that a right answer earns onto its head. That knocks the question over, which has been answered. Resolves once it has landed. */
  wear(block: THREE.Object3D): Promise<void> {
    this.moving(block, HEAD.at.x, HEAD.at.y + HEAD.falls, HEAD.at.z);
    return new Promise((onLanded) => (this.worn = { block, age: 0, onLanded }));
  }
  private moveWorn(dt: number): void {
    const { worn } = this;
    if (!worn) return;
    worn.age += dt;
    const fallen = Math.min(1, worn.age / HEAD.seconds);
    worn.block.position.y = HEAD.at.y + HEAD.falls * (1 - fallen * fallen);
    if (fallen < 1) return;
    if (worn.onLanded) {
      this.lip.write([{ text: "The door's open. Tap to put me down.", size: 31 }], 4);
      worn.onLanded();
      worn.onLanded = null;
    }
    const tip = SIGN.tips * Math.min(1, (worn.age - HEAD.seconds) / SIGN.seconds) ** 2;
    const { mesh } = this.ask;
    mesh.rotation.x = tip;
    mesh.position.set(0, SIGN.y - SIGN.half + Math.cos(tip) * SIGN.half, SIGN.z + Math.sin(tip) * SIGN.half);
    if (!this.isCalm) worn.block.rotation.z = 0.05 * Math.sin(worn.age * 26) * Math.exp(-(worn.age - HEAD.seconds) * 7);
  }
  get isAnswered(): boolean {
    return this.phase === "over";
  }
  /** Everything as somebody who has the answer would find it. */
  finish(run: Run): void {
    const { answer } = this.chapter.question!;
    this.picks = { ...answer };
    for (const piece of this.pieces) {
      this.stop(piece.object);
      const isIn = piece.index === answer[KEYS[piece.step]] && (piece.step !== 1 || piece.contract === answer.contract);
      piece.is = isIn ? "in" : "away";
      if (isIn) piece.object.position.copy(SOCKETS[piece.step]);
    }
    this.run = run;
    this.unit = notesInOne(this.expected.kept);
    this.phase = "over";
    this.isRight = true;
    this.out = this.landed = this.due;
    this.flow.takeBack();
    this.flow.fill(answer.event, this.dueIn.kept);
    this.wheels.use(this.measure === "sum" ? 11 : 7);
    this.shown = this.wholeAnswer;
    this.wheels.set(this.shown);
  }

  // ---- The little door ----

  private turnPage(): void {
    this.sounds.creak(0.4);
    const pages = this.pages();
    this.page++;
    this.takeHome.mesh.visible = this.canTakeHome && this.page === pages.length - 1;
    if (this.takeHome.mesh.visible) this.takeHome.write([{ text: TAKE_HOME.says, size: 34 }], 6);
    if (this.page >= pages.length) return this.closeDoor();
    const { title, text, isCode } = pages[this.page]!;
    this.sheet.write([{ text: title, size: 27, color: "#b3261c", align: "left" }, { text: " ", size: 8 }, { text, size: isCode ? 16.5 : 28, align: "left", ...(isCode && { font: FONTS.screen }) }, { text: `\n${this.page < pages.length - 1 ? "Tap to turn the page." : "Tap to close it."}`, size: 22, color: "#14494b", align: "left" }], 20);
  }
  private get canTakeHome(): boolean {
    return this.events.takeHome !== undefined && this.isAnswered && this.run !== null;
  }
  private closeDoor(): void {
    this.page = -1;
    this.takeHome.mesh.visible = false;
    this.sounds.impact(0.2, 2);
  }
  private pages(): { title: string; text: string; isCode: boolean }[] {
    const { contract, event, measure } = this.picks;
    if (contract === undefined || event === undefined || measure === undefined) return [{ title: "How it works", text: "It's empty in here! Put your three things in.", isCode: false }];
    const files = generateIndexer(this.run?.spec ?? specFor(this.chapter, { contract, event, measure }));
    const plain = (code: string) => code.split("\n").filter((line) => !line.startsWith("#")).join("\n").trim();
    return [
      { title: "1. What to read", text: `config.yaml\n\n${plain(files["config.yaml"])}`, isCode: true },
      { title: "2. What to remember", text: `schema.graphql\n\n${plain(files["schema.graphql"])}`, isCode: true },
      { title: "3. What to do with each note", text: `src/handlers/handlers.ts\n\n${plain(files["src/handlers/handlers.ts"])}`, isCode: true },
      ...(this.canTakeHome ? [{ title: "It's yours", text: "This is a real machine. It works at home, too.", isCode: false }] : []),
    ];
  }

  // ---- Every frame ----

  override update(dt: number): void {
    super.update(dt);
    this.age = this.phase === "running" ? this.age + dt : this.age;
    this.sinceTold += dt;
    this.sinceTock += dt;
    this.sinceDoorman += dt;
    for (const piece of this.pieces) this.pop(piece, dt);
    this.hopInAlone(dt);
    this.pictures.glue(this.group, this.pieces);
    if (this.phase === "running" || (this.phase === "over" && this.run)) this.runOn(dt);
    // Not while it lies on the desk: nobody has read it then.
    if (this.phase === "telling" && !this.hasFailed && this.isUp && this.sinceTold > READ_FOR && this.page < 0) this.again();
    this.flow.update(dt);
    this.wheels.update(dt);
    this.moveBelt(dt, this.phase === "running", this.blocksPerSecond);
    this.moveWorn(dt);
    this.look(dt, this.wantedGlance, this.phase === "over" && this.sinceTold < 2.2 && !QUIET.includes(this.chapter.id));
    this.moveRest(dt);
  }
  private hopInAlone(dt: number): void {
    const { offered } = this;
    const only = offered[0];
    if (offered.length !== 1 || !this.isPieceFree(only!) || only!.heldFor > 0) return;
    this.aloneFor += dt;
    if (this.aloneFor > ALONE) this.goIn(only!);
  }
  private pop(piece: Piece, dt: number): void {
    const { object } = piece;
    const isOut = piece.is !== "away";
    piece.wait -= dt;
    const place = piece.is === "in" ? SOCKETS[piece.step] : piece.at;
    piece.heldFor = (piece.is === "in" || piece.is === "offered") && !this.isMoving(object) && object.position.distanceTo(place) > 1e-4 ? piece.heldFor + dt : 0;
    if (isOut && piece.wait > 0) piece.size = 0;
    else piece.size = clamp(piece.size + (isOut ? dt / 0.26 : -dt / 0.14), 0, 1);
    object.visible = piece.size > 0;
    // On the tray they stand in rows: each shadow is another draw call.
    object.children[0]!.castShadow = piece.is === "in";
    const t = piece.size;
    // A little too big for a moment, as things are that jump up.
    const bounce = this.isCalm || !isOut ? 0 : Math.sin(t * Math.PI) * 0.16;
    object.scale.setScalar(Math.max(1e-3, t * t * (3 - 2 * t) + bounce));
    if (piece.step === 2 && piece.is === "in") {
      // The heavier it gets, the lower it sits, if it is a pair of scales. And the doorman shakes his head.
      const shake = this.isCalm ? 0 : Math.sin(this.sinceDoorman * 30) * 0.03 * Math.exp(-this.sinceDoorman * 7);
      object.rotation.y = this.measure === "unique" ? shake : 0;
    }
  }
  private get wantedGlance(): readonly [x: number, y: number] {
    const { phase, time } = this;
    if (phase === "running") return this.readingGlance;
    if (phase === "telling") return this.sinceTold < 1.2 ? [-0.2, -0.9] : [0, 0];
    // Whatever was that?
    if (phase === "over") return this.worn && this.worn.age < 1.6 ? [-0.3, 0.95] : [0, 0.1];
    const pointed = this.offered[this.pointed];
    if (pointed) return [clamp((pointed.at.x - EYES.x) * 5, -1, 1), -0.9];
    return time % 7 < 4.6 ? [-0.35, -0.85] : [0, 0];
  }
  private moveRest(dt: number): void {
    const { moth, isCalm, time } = this;
    this.swallowAndSay(dt, this.phase === "telling" || this.phase === "over" || (this.phase === "running" && this.written !== ""));
    this.doorAt = approach(this.doorAt, this.page >= 0 ? 1 : 0, 8, dt);
    this.door.rotation.y = -this.doorAt * 1.9;
    this.sheet.mesh.visible = this.doorAt > 0.04;
    this.sheet.mesh.scale.setScalar(Math.max(1e-3, this.doorAt));
    this.sheet.mesh.position.set(DOOR.x * (1 - this.doorAt), DOOR.y + DOOR.height / 2 + (0.44 - DOOR.y - DOOR.height / 2) * this.doorAt, 0.02 + 0.125 * this.doorAt);
    if (moth.visible) {
      // Up out of the jar, and then round and round in front of it.
      const around = this.sinceTold * 1.1;
      const out = Math.min(1, this.sinceTold / 1.6);
      moth.scale.setScalar(1 + out * 0.8);
      moth.position.set(JAR.x + Math.sin(around) * 0.06 * out, JAR.base + JAR.foot + 0.03 + out * 0.075 + Math.sin(around * 2.3) * 0.014 * out, JAR.z + 0.055 * out);
      moth.rotation.z = Math.sin(around * 1.7) * 0.3;
      const flap = isCalm ? 0.4 : 0.55 + Math.sin(time * 9) * 0.5;
      for (const [i, wing] of moth.children.slice(-2).entries()) wing.rotation.y = (i ? -1 : 1) * flap;
    }
  }
  override dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    super.dispose();
    this.pictures.dispose();
    this.sheet.dispose();
  }
}
