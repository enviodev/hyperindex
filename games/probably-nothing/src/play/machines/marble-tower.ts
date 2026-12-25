import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, buttonShape, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Jury } from "./jury.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** How many times one ball goes round, and how many marbles are owed. */
const LAPS = 3;
const OWED = 1;

const MARBLE = 0.052;
const BALL = 0.075;
const COLORS = [PAINT.red, PAINT.blue, PAINT.green] as const;
const BODY = { width: 0.62, height: 0.36, depth: 0.3, z: -0.11, bottom: 0.03 };
const FACE = BODY.z + BODY.depth / 2;
const TOP = BODY.bottom + BODY.height;
const EYES = { y: 0.3, apart: 0.1, white: 0.056, black: 0.027 };
const MOUTH = { y: 0.15, width: 0.19, height: 0.13 };
const GROOVE = { y: 0.03, z: 0.18, width: 0.7 };
/** Where the marbles come to rest, in the order they come out in: left, right, and one between them. */
const RESTS = [-0.22, 0.22, 0] as const;
/** The ball rolls in front of the posts, where everybody can see it. */
const TRACK_Z = 0.0;
const FUNNEL = { x: 0.24, y: 1.17, radius: 0.19, neck: 0.085 };
/** Which way each slope goes, from the highest to the lowest. The last one ends over the bell. */
const SLOPES = [{ from: [0.27, 1.0], to: [-0.23, 0.9] }, { from: [-0.27, 0.78], to: [0.23, 0.68] }, { from: [0.27, 0.56], to: [-0.38, 0.45] }] as const;
const SLOPE_PAINT = [PAINT.yellow, PAINT.teal, PAINT.orange] as const;
const BELL = new THREE.Vector3(-0.55, 0.12, 0.02);
const BELL_TOP = BELL.y + 0.155;
/** Where the ball waits. */
const DISH = new THREE.Vector3(-0.95, 0.045, 0.14);
const START = DISH.clone().setY(DISH.y + BALL - 0.01);
const CUP = { x: 0.52, z: 0.17, high: 0.15, radius: 0.088 };
const PAGE = new THREE.Vector3(0.84, 0.41, -0.06);
/** From the middle of the page to the top of the 1 that is written on it. */
const DIGIT = { x: 0.1, y: -0.045, high: 0.13 };
const SHOULDER = new THREE.Vector3(BODY.width / 2 + 0.01, 0.27, 0.02);
const ARM = 0.31;
/** Where the hand with the pencil is when it isn't writing. */
const IDLE = new THREE.Vector3(0.5, 0.52, 0.1);
const PAPER = new THREE.Vector3(PAGE.x + DIGIT.x, PAGE.y + DIGIT.y, PAGE.z + 0.075);
const JURY = [new THREE.Vector3(-0.98, 0.79, -0.15), new THREE.Vector3(-0.68, 0.79, -0.15), new THREE.Vector3(0.84, 0.85, -0.1)];
/** Seconds from the bell to the marble in the mouth, down the tongue, and along the groove. */
const GIVES = { gulp: 0.12, tongue: 0.2, rolls: 0.34 };
/** It writes slowly, with its tongue out, from the first bell on. All but the last bit of it, until the last marble is out. */
const WRITES = { from: 0.5, seconds: 3.6, most: 0.9, finish: 0.35 };
/** Seconds after the ball has knocked on the lid. */
const ENDS = { counts: 0.5, each: 0.34, proud: 1.6, over: 2.1 };
/** Seconds after the ball was put where it doesn't belong. */
const CHEWS = { spits: 0.75 };
const RETURNS = { takes: 0.55, back: 1.5 };

/** Metres above the ground, for something that hops `high` once in `seconds`. */
const hop = (since: number, seconds: number, high: number) => (since < 0 || since > seconds ? 0 : Math.sin((since / seconds) * Math.PI) * high);

interface Leg {
  to: THREE.Vector3;
  seconds: number;
  /** Metres that it goes higher on the way. */
  up?: number;
  /** Falls or rolls: it starts slowly. */
  isFall?: true;
  /** Round the rim of the funnel, and nearer to the hole all the time. */
  isRim?: true;
  then?(): void;
}
interface Marble {
  object: THREE.Object3D;
  /** Seconds since it was asked for. Null: it is still inside. */
  age: number | null;
  hasLanded: boolean;
}

/**
 * A marble run with two rules. The bell gives a marble, and then it is written down that it has. The ball bounces off
 * the bell and back in at the top, so it goes round and is paid again, for as long as nothing has been written.
 */
export class MarbleTower extends Machine {
  /** How many times the bell was rung. */
  rung = 0;
  /** What stands behind "paid" on its page. */
  paid = 0;
  private readonly body: THREE.Object3D;
  private readonly eyes: THREE.Object3D;
  private readonly pupils: THREE.Object3D;
  private readonly bell: THREE.Object3D;
  private readonly lid: THREE.Object3D;
  private readonly ball: THREE.Object3D;
  private readonly arm: { upper: THREE.Object3D; lower: THREE.Object3D; hand: THREE.Object3D };
  private readonly digit: THREE.Object3D;
  private readonly marbles: Marble[];
  private readonly labels: Label[];
  private readonly jury: Jury;
  private readonly glance = new THREE.Vector2();
  private readonly reach = IDLE.clone();
  private readonly funnel: Socket;
  /** What is left of the way that the ball goes by itself, and where the first of it began. */
  private way: Leg[] = [];
  private readonly from = new THREE.Vector3();
  private along = 0;
  private wrong: { at: "mouth" | "cup"; since: number } | null = null;
  private isOpen = false;
  private time = 0;
  private sinceRing = 9;
  /** How much of the 1 is there, and for how long it has been at it. */
  private written = 0;
  private wroteFor = -WRITES.from;
  /** Seconds since the ball knocked on the lid. */
  private sinceKnock: number | null = null;
  /** How far things shake, squash and swing: 0 for whoever asked for less of that. */
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<MarbleTower> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const still = new Workbench("marble tower");
    // A groove for what comes out, with a lip so that nothing rolls off.
    still.add("paint", put(board(GROOVE.width, 0.03, 0.15, 0.01), 0, GROOVE.y - 0.015, GROOVE.z), PAINT.navy, 0.5);
    for (const side of [-1, 1]) {
      still.add("paint", put(board(GROOVE.width, 0.05, 0.02, 0.008), 0, GROOVE.y + 0.005, GROOVE.z + side * 0.078), PAINT.teal, 0.6);
      still.add("paint", put(board(0.025, 0.07, 0.15, 0.01), side * (GROOVE.width / 2), GROOVE.y + 0.01, GROOVE.z), PAINT.teal, 0.6);
    }
    still.add("paint", put(lathed(0.13, 0.16, BELL.y, 36, 0.012), BELL.x, BELL.y / 2, BELL.z), PAINT.teal, 0.6);
    still.add("paint", put(lathed(0.11, 0.12, DISH.y, 32, 0.01), DISH.x, DISH.y / 2, DISH.z), PAINT.cream, 0.5).add("paint", put(plain(new THREE.TorusGeometry(0.1, 0.014, 10, 32)), DISH.x, DISH.y, DISH.z, { tilt: Math.PI / 2 }), PAINT.red, 0.3);
    // The two rules stand on posts, one on each side: the bell on the left, the page on the right.
    still.add("wood", put(board(0.035, 0.7, 0.03, 0.008), -0.82, 0.35, -0.18)).add("paint", put(board(0.56, 0.34, 0.03, 0.012), -0.82, 0.62, -0.155), PAINT.yellow, 0.5);
    for (const side of [-1, 1]) still.add("wood", put(board(0.035, 0.7, 0.03, 0.008), PAGE.x + side * 0.17, 0.34, -0.14, { lean: side * 0.06 }));
    still.add("wood", put(board(0.56, 0.74, 0.025, 0.012), PAGE.x, 0.47, PAGE.z - 0.02));
    // A cup with other pencils in it. Not for balls.
    still.add("paint", put(plain(new THREE.CylinderGeometry(CUP.radius, CUP.radius * 0.86, CUP.high, 28, 1, true)), CUP.x, CUP.high / 2, CUP.z), PAINT.pink, 0.3).add("paint", put(plain(new THREE.TorusGeometry(CUP.radius, 0.009, 8, 30)), CUP.x, CUP.high, CUP.z, { tilt: Math.PI / 2 }), PAINT.cream, 0.3).add("matt", put(lathed(CUP.radius * 0.95, CUP.radius * 0.84, 0.09, 24), CUP.x, 0.046, CUP.z), "#4a2a2a");
    const pencil = { turn: 0.5, lean: -0.32 };
    still.add("paint", put(lathed(0.012, 0.012, 0.24, 6, 0.002), CUP.x + 0.06, 0.18, CUP.z - 0.03, pencil), PAINT.green, 0.3);

    const body = new Workbench("obedient");
    const { width, height, depth, z, bottom } = BODY;
    body.add("paint", put(board(width, height, depth, 0.035), 0, bottom + height / 2, z), PAINT.red, 0.5).add("paint", put(board(width + 0.05, 0.05, depth + 0.05, 0.016), 0, bottom + 0.012, z), PAINT.yellow, 0.6);
    // A mouth, with a tongue that marbles roll down.
    body.add("paint", put(cutOut(roundedShape(MOUTH.width + 0.05, MOUTH.height + 0.05, 0.075), 0.018), 0, MOUTH.y, FACE - 0.006), PAINT.cream, 0.4).add("matt", put(cutOut(roundedShape(MOUTH.width, MOUTH.height, 0.06), 0.01, 0.002), 0, MOUTH.y, FACE + 0.004), "#2a1210");
    body.add("paint", put(board(0.13, 0.018, 0.12, 0.008), 0, 0.075, FACE + 0.05, { tilt: 0.3 }), PAINT.pink, 0.2);
    // Two posts, three slopes between them, and a funnel over the highest.
    for (const side of [-1, 1]) body.add("paint", put(board(0.05, 0.86, 0.05, 0.012), side * 0.27, TOP + 0.41, z - 0.03), PAINT.navy, 0.5);
    for (const [i, { from, to }] of SLOPES.entries()) {
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      const long = Math.hypot(dx, dy) + (i === 2 ? 0.06 : 0.12);
      const at = { lean: Math.atan2(dy, dx) + (dx < 0 ? Math.PI : 0) };
      const [x, y] = [(from[0] + to[0]) / 2 + (i === 2 ? 0.03 : 0), (from[1] + to[1]) / 2 - BALL - 0.012];
      body.add("paint", put(board(long, 0.024, 0.16, 0.008), x, y, TRACK_Z, at), SLOPE_PAINT[i]!, 0.5);
      for (const side of [-1, 1]) body.add("paint", put(board(long, 0.05, 0.016, 0.006), x, y + 0.018, TRACK_Z + side * 0.082, at), SLOPE_PAINT[i]!, 0.4);
      // What turns it round at the end.
      if (i < 2) body.add("paint", put(board(0.022, 0.17, 0.17, 0.008), to[0] + Math.sign(dx) * 0.115, to[1] - 0.05, TRACK_Z), PAINT.cream, 0.4);
    }
    const outline = [[FUNNEL.neck, -0.1], [FUNNEL.neck, -0.06], [FUNNEL.radius, 0.03], [FUNNEL.radius + 0.012, 0.03], [FUNNEL.neck + 0.014, -0.07], [FUNNEL.neck + 0.014, -0.1], [FUNNEL.neck, -0.1]].map(([x, y]) => new THREE.Vector2(x, y)).reverse();
    body.add("paint", put(plain(new THREE.LatheGeometry(outline, 40)), FUNNEL.x, FUNNEL.y, TRACK_Z), PAINT.red, 0.3).add("paint", put(board(0.05, 0.1, 0.12, 0.01), 0.27, FUNNEL.y - 0.07, z + 0.03), PAINT.navy, 0.5);

    const eyes = new Workbench("obedient eyes");
    for (const side of [-1, 1]) eyes.add("gloss", put(plain(new THREE.SphereGeometry(EYES.white, 24, 16).scale(1, 1.12, 0.45)), side * EYES.apart, 0, 0), "#fffaf0");
    const pupils = new Workbench("obedient pupils");
    for (const side of [-1, 1]) pupils.add("gloss", put(plain(new THREE.SphereGeometry(EYES.black, 18, 12).scale(1, 1.1, 0.4)), side * EYES.apart, 0, 0), "#17120f");
    const bell = new Workbench("big bell");
    bell.add("gold", put(plain(new THREE.SphereGeometry(0.115, 34, 16, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.95, 1)), 0, 0.004, 0), "#f0c04a").add("gold", put(lathed(0.125, 0.125, 0.014, 34, 0.005), 0, 0.007, 0), "#f0c04a");
    bell.add("gold", put(lathed(0.018, 0.018, 0.04, 16, 0.004), 0, 0.125, 0), "#f0c04a").add("gloss", put(buttonShape().scale(0.075, 0.12, 0.075), 0, 0.14, 0), PAINT.red);
    const lid = new Workbench("lid").add("paint", put(lathed(FUNNEL.radius + 0.014, FUNNEL.radius + 0.014, 0.022, 36, 0.006), -FUNNEL.radius, 0.012, 0), PAINT.navy, 0.4).add("paint", put(plain(new THREE.SphereGeometry(0.022, 16, 12)), -FUNNEL.radius, 0.036, 0), PAINT.yellow);
    const limb = (id: string) => new Workbench(id).add("paint", put(lathed(0.021, 0.021, ARM, 18, 0.008), 0, ARM / 2, 0), PAINT.red, 0.5).add("paint", put(plain(new THREE.SphereGeometry(0.03, 18, 12)), 0, 0, 0), PAINT.yellow).glue();
    // Its origin is the point of the pencil.
    const hand = new Workbench("hand").add("paint", put(plain(new THREE.SphereGeometry(0.042, 20, 14)), -0.02, 0.1, 0.015), PAINT.cream);
    const slant = { lean: 0.24 };
    hand.add("paint", put(lathed(0.014, 0.014, 0.17, 6, 0.002), -0.03, 0.125, 0, slant), PAINT.blue, 0.3).add("matt", put(lathed(0.013, 0.002, 0.036, 12, 0.0005), -0.0045, 0.018, 0, slant), "#e8c79a").add("felt", put(lathed(0.015, 0.015, 0.026, 12, 0.004), -0.053, 0.216, 0, slant), PAINT.pink);
    const digit = new Workbench("one").add("matt", put(board(0.03, DIGIT.high, 0.004, 0.0015), 0, -DIGIT.high / 2, 0), "#d1402f").add("matt", put(board(0.026, 0.05, 0.004, 0.0015), -0.019, -0.021, 0, { lean: -0.85 }), "#d1402f");
    const striped = (id: string, radius: number, color: string) => new Workbench(id).add("gloss", plain(new THREE.SphereGeometry(radius, 30, 20)), color).add("gloss", put(plain(new THREE.TorusGeometry(radius - 0.004, radius * 0.12, 8, 32)), 0, 0, 0, { tilt: 0.5, turn: 0.4 }), "#fff6df").glue();
    const isPlaced = (made: THREE.Group, at: THREE.Vector3) => (made.position.copy(at), made);
    return new MarbleTower(sounds, isCalm, {
      still: await still.glue(), body: await body.glue(), eyes: await eyes.glue(), pupils: await pupils.glue(), bell: await bell.glue(), lid: await lid.glue(),
      upper: await limb("upper arm"), lower: await limb("lower arm"), hand: await hand.glue(), digit: await digit.glue(),
      ball: isPlaced(await striped("the ball", BALL, PAINT.yellow), START), marbles: await Promise.all(COLORS.map((color, i) => striped(`marble ${i}`, MARBLE, color))), jury: await Jury.load(JURY, isCalm),
    });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, made: Record<"still" | "body" | "eyes" | "pupils" | "bell" | "lid" | "ball" | "upper" | "lower" | "hand" | "digit", THREE.Group> & { marbles: THREE.Group[]; jury: Jury }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.jury = made.jury;
    this.group.add(made.still, made.jury.group);
    this.eyes = made.eyes;
    this.pupils = made.pupils;
    this.eyes.position.set(0, EYES.y, FACE + 0.004);
    this.pupils.position.z = 0.022;
    this.eyes.add(this.pupils);
    this.lid = made.lid;
    // It hangs beside the funnel, by its edge.
    this.lid.position.set(FUNNEL.x + FUNNEL.radius + 0.004, FUNNEL.y + 0.032, TRACK_Z);
    this.body = this.moving(made.body.add(this.eyes, this.lid));
    this.bell = this.moving(made.bell, ...BELL.toArray());
    this.arm = { upper: this.moving(made.upper), lower: this.moving(made.lower), hand: this.moving(made.hand) };
    this.digit = this.moving(made.digit, PAGE.x + DIGIT.x, PAGE.y + DIGIT.y, PAGE.z + 0.004);
    this.digit.visible = false;
    this.ball = this.moving(made.ball, ...START.toArray());
    this.marbles = made.marbles.map((object) => {
      object.visible = false;
      return { object: this.moving(object), age: null, hasLanded: false };
    });
    const socket = (id: string, at: THREE.Vector3, snapsWithin: number): Socket => ({ id, on: this.group, at, snapsWithin, accepts: () => this.isOpen && this.rung === 0 });
    this.funnel = socket("funnel", new THREE.Vector3(FUNNEL.x - 0.1, FUNNEL.y + BALL + 0.02, TRACK_Z), 0.09);
    this.sockets.push(this.funnel, socket("mouth", new THREE.Vector3(0, MOUTH.y, FACE + 0.05), 0.05), socket("cup", new THREE.Vector3(CUP.x, CUP.high + 0.04, CUP.z), 0.05));
    this.grips.push({ id: "ball", on: this.group, object: this.ball, radius: 0.13, enabled: false, verb: "carry", mass: 0.8, sockets: this.sockets, onDrop: (socket) => socket && this.drop(socket) });

    const [paper, ink] = ["#f8efd6", "#2e2018"];
    const label = (lines: { text: string; size: number; color?: string }[], width: number, height: number, [x, y, z]: readonly [number, number, number], align: CanvasTextAlign = "center") => {
      const made = new Label(lines.map((line) => ({ ...line, font: FONTS.hand, weight: 400 })), width, height, { background: paper, ink, align }, 0.14);
      made.mesh.position.set(x, y, z);
      this.group.add(made.mesh);
      return made;
    };
    this.labels = [
      label([{ text: "Rule 1", size: 62, color: "#b3261c" }, { text: "Bell? Give", size: 88 }, { text: "one marble.", size: 88 }], 0.51, 0.29, [-0.82, 0.62, -0.138]),
      label([{ text: "Rule 2", size: 62, color: "#b3261c" }, { text: "Write it down.", size: 80 }], 0.5, 0.2, [PAGE.x, 0.71, PAGE.z - 0.005]),
      label([{ text: `Owed  ${OWED}`, size: 130 }, { text: "Paid", size: 130 }], 0.46, 0.38, [PAGE.x, PAGE.y - 0.01, PAGE.z - 0.004], "left"),
    ];
    this.moveArm(9);
  }

  /** From now on the ball can be picked up. */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = this.grips[0]!.enabled = true;
  }
  /** What somebody who knows would do. */
  get next(): { do: "carry"; grip: Grip; to: Socket } | null {
    const grip = this.grips[0]!;
    return grip.enabled ? { do: "carry", grip, to: this.funnel } : null;
  }
  /** How many marbles have come out of its mouth. */
  get out(): number {
    return this.marbles.filter(({ object }) => object.visible).length;
  }
  /** It has given, counted and written, and sits there pleased with itself. */
  get isOver(): boolean {
    return this.sinceKnock !== null && this.sinceKnock >= ENDS.over;
  }
  applaud(): void {
    this.jury.clap();
  }
  /** Three marbles out and one written down, whoever did it. */
  finish(): void {
    this.rung = LAPS;
    this.grips[0]!.enabled = false;
    this.way = [];
    this.wrong = null;
    this.stop(this.ball);
    this.group.attach(this.ball);
    this.ball.position.copy(START);
    this.ball.visible = true;
    for (const [i, marble] of this.marbles.entries()) {
      marble.age ??= 9;
      marble.hasLanded = marble.object.visible = true;
      marble.object.position.set(RESTS[i]!, GROOVE.y + MARBLE, GROOVE.z);
    }
    this.sinceKnock = ENDS.over;
    this.write(1);
  }

  private drop({ id }: Socket): void {
    this.grips[0]!.enabled = false;
    if (id === "funnel") {
      this.go([{ to: new THREE.Vector3(FUNNEL.x, FUNNEL.y - 0.02, TRACK_Z), seconds: 0.95, isRim: true, then: () => this.sounds.pop(0.7) }, ...this.lap(0)]);
      this.sounds.rattle(3, 0.8);
    } else this.wrong = { at: id === "cup" ? "cup" : "mouth", since: 0 };
  }
  /** From the neck of the funnel to the bell, and off it, back in at the top. Each time is quicker. */
  private lap(count: number): Leg[] {
    const quick = 1 + count * 0.28;
    const at = ([x, y]: readonly [number, number]) => new THREE.Vector3(x, y, TRACK_Z);
    const slopes = SLOPES.flatMap(({ from, to }, i): Leg[] => [
      { to: at(from), seconds: 0.12 / quick, isFall: true, then: () => this.sounds.tock(4 - i) },
      { to: at(to), seconds: 0.36 / quick, isFall: true },
    ]);
    const bounce: Leg = count + 1 < LAPS
      ? { to: new THREE.Vector3(FUNNEL.x, FUNNEL.y, TRACK_Z), seconds: 0.62, up: 0.34, then: () => this.go(this.lap(count + 1)) }
      // So high that there is time to write something down.
      : { to: new THREE.Vector3(FUNNEL.x - 0.03, FUNNEL.y + 0.06 + BALL, TRACK_Z), seconds: 1.75, up: 1.7, then: () => this.knockOnLid() };
    return [...slopes, { to: new THREE.Vector3(BELL.x, BELL_TOP + BALL, BELL.z), seconds: 0.15, isFall: true, then: () => this.ring() }, bounce];
  }
  private go(way: Leg[]): void {
    this.way.push(...way);
    this.from.copy(this.ball.position);
    this.along = 0;
  }
  private ring(): void {
    this.marbles[this.rung]!.age = 0;
    this.rung++;
    this.sinceRing = 0;
    this.sounds.bell(0.8);
    this.sounds.boing(0.5, this.rung === LAPS ? 1.4 : 1.1);
  }
  private knockOnLid(): void {
    this.sinceKnock = 0;
    this.sounds.tock(0);
    this.sounds.impact(0.8, 3, "box");
    this.jury.jump();
    this.sendBack(0.7, 0.2);
  }
  private sendBack(seconds: number, high: number): void {
    this.send(this.ball, START, { seconds, hop: high, then: () => {
      this.sounds.impact(0.5, 2.5);
      this.grips[0]!.enabled = this.isOpen && this.rung === 0;
    } });
  }
  private write(share: number): void {
    this.written = share;
    this.digit.visible = share > 0;
    this.digit.scale.y = Math.max(share, 1e-3);
    if (share < 1 || this.paid === OWED) return;
    this.paid = OWED;
    this.sounds.tock(1);
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.sinceRing += dt;
    this.roll(dt);
    if (this.wrong) this.putBack(this.wrong, dt);
    for (const [i, marble] of this.marbles.entries()) this.give(marble, i, dt);
    this.keepBooks(dt);
    if (this.sinceKnock !== null) this.end(this.sinceKnock, (this.sinceKnock += dt));
    const { bell, body, sinceRing } = this;
    const squeeze = this.sway * hop(sinceRing, 0.2, 1);
    bell.scale.set(1 + squeeze * 0.12, 1 - squeeze * 0.28, 1 + squeeze * 0.12);
    bell.rotation.z = Math.sin(sinceRing * 34) * 0.1 * this.sway * Math.exp(-sinceRing * 6);
    const chews = this.wrong?.at === "mouth" ? Math.sin(this.wrong.since * 26) * 0.025 * this.sway : 0;
    const squash = chews + this.sway * (-0.05 * hop(sinceRing, 0.16, 1) + 0.03 * hop(sinceRing - 0.16, 0.24, 1));
    body.scale.set(1 - squash * 0.6, 1 + squash * 0.5, 1 - squash * 0.6);
    this.lid.rotation.z = approach(this.lid.rotation.z, this.paid ? 0 : -Math.PI * 0.62, this.paid ? 16 : 9, dt);
    this.look(dt);
    this.moveArm(dt);
    this.jury.isPuzzled = this.wrong !== null && this.wrong.since > 0.2;
    // Everybody follows the ball, up, down and round.
    this.jury.watching = this.ball.position.distanceTo(START) > 0.05 ? this.ball.position : null;
    this.jury.update(dt);
  }
  private roll(dt: number): void {
    let left = dt;
    while (this.way[0] && left > 0) {
      const { ball, from, way } = this;
      const leg = way[0]!;
      const before = ball.position.clone();
      this.along += left;
      const t = clamp(this.along / leg.seconds, 0, 1);
      left = this.along - leg.seconds;
      if (leg.isRim) {
        const angle = Math.PI + t * Math.PI * 5;
        const out = (FUNNEL.radius - 0.075) * (1 - smoothstep(0.35, 1, t) * 0.96);
        ball.position.set(FUNNEL.x + Math.cos(angle) * out, FUNNEL.y + BALL - 0.01 - (1 - out / (FUNNEL.radius - 0.075)) * 0.1, TRACK_Z + Math.sin(angle) * out);
      } else ball.position.lerpVectors(from, leg.to, leg.isFall ? t * (0.45 + 0.55 * t) : t).y += (leg.up ?? 0) * 4 * t * (1 - t);
      ball.rotation.z -= (ball.position.x - before.x) / BALL;
      if (t < 1) return;
      ball.position.copy(leg.to);
      from.copy(leg.to);
      this.along = 0;
      way.shift();
      leg.then?.();
    }
  }
  /** Chewed and spat out, or handed back by the one with the pencil, who is very polite about it. */
  private putBack(wrong: NonNullable<MarbleTower["wrong"]>, dt: number): void {
    const before = wrong.since;
    wrong.since += dt;
    const at = (moment: number) => before <= moment && wrong.since > moment;
    if (wrong.at === "mouth") {
      if (at(0)) this.sounds.rattle(6, 0.6, "wood");
      this.ball.visible = wrong.since > CHEWS.spits;
      if (!at(CHEWS.spits)) return;
      this.sounds.pop(0.7);
      this.sounds.boing(0.5, 1.3);
      this.wrong = null;
      return this.sendBack(0.65, 0.4);
    }
    if (at(0)) this.sounds.impact(0.4, 2.5, "box");
    if (at(RETURNS.takes)) this.sounds.squeak(1.2);
    if (wrong.since > RETURNS.takes) this.ball.position.copy(this.reach).add(new THREE.Vector3(-0.02, 0.0, 0.05));
    if (at(RETURNS.back)) {
      this.wrong = null;
      this.sendBack(0.5, 0.25);
    }
  }
  private give(marble: Marble, i: number, dt: number): void {
    if (marble.age === null || marble.hasLanded) return;
    const before = marble.age;
    marble.age += dt;
    const { object } = marble;
    const out = marble.age - GIVES.gulp;
    if (before < GIVES.gulp && out >= 0) {
      this.sounds.pop(0.9 + i * 0.12);
      object.visible = true;
    }
    const down = clamp(out / GIVES.tongue, 0, 1);
    const along = clamp((out - GIVES.tongue) / GIVES.rolls, 0, 1);
    const eased = 1 - (1 - along) ** 2;
    const inMouth = MOUTH.y - 0.005;
    object.position.set(RESTS[i]! * eased, inMouth + (GROOVE.y + MARBLE - inMouth) * down * down + hop(out - GIVES.tongue, 0.16, 0.02), FACE - 0.08 + (GROOVE.z - FACE + 0.08) * down);
    object.rotation.set((down * 0.2) / MARBLE, 0, (-RESTS[i]! * eased) / MARBLE);
    if (along < 1) return;
    marble.hasLanded = true;
    this.sounds.impact(0.05, 3, "glass");
  }
  private keepBooks(dt: number): void {
    if (this.rung === 0 || this.paid === OWED) return;
    this.wroteFor += dt;
    if (this.wroteFor < 0) return;
    const isLastOut = this.marbles.every(({ hasLanded }) => hasLanded);
    this.write(isLastOut ? Math.min(1, this.written + dt / (WRITES.finish / (1 - WRITES.most))) : Math.min(WRITES.most, this.wroteFor / WRITES.seconds));
  }
  /** It counts what is there. Three. And it wrote down one, so that is right, as far as it knows. */
  private end(before: number, now: number): void {
    const at = (moment: number) => before < moment && now >= moment;
    for (const [i, place] of [0, 2, 1].entries()) {
      const from = ENDS.counts + i * ENDS.each;
      if (at(from)) this.sounds.tock(i);
      this.marbles[place]!.object.position.y = GROOVE.y + MARBLE + hop(now - from, 0.24, 0.05);
    }
    if (at(ENDS.proud)) this.sounds.bell(0.3);
  }
  /** What it is looking at, from -1 to 1 each way. */
  private get wanted(): readonly [x: number, y: number] {
    const { sinceKnock, ball, wrong } = this;
    if (wrong?.at === "mouth") return [0, -1];
    if (sinceKnock !== null) return sinceKnock > ENDS.counts && sinceKnock < ENDS.proud ? [Math.floor((sinceKnock - ENDS.counts) / ENDS.each) * 0.8 - 0.8, -1] : [0, 0];
    // From the first bell on it only has eyes for what it writes.
    if (this.rung > 0) return this.sinceRing < 0.25 ? [-1, 0] : [1, 0.1];
    return [clamp(ball.position.x * 1.4, -1, 1), clamp((ball.position.y - EYES.y) * 1.5, -1, 1)];
  }
  private look(dt: number): void {
    const [x, y] = this.wanted;
    this.glance.set(approach(this.glance.x, x, 16, dt), approach(this.glance.y, y, 16, dt));
    this.pupils.position.set(this.glance.x * 0.024, this.glance.y * 0.028, 0.022);
    const { sinceKnock, time } = this;
    const isBlinking = sinceKnock === null ? time % 3.7 > 3.58 : [0.3, 1.75].some((from) => sinceKnock > from && sinceKnock < from + 0.12);
    this.eyes.scale.y = isBlinking ? 0.12 : 1;
  }
  private moveArm(dt: number): void {
    const { reach, arm, wrong } = this;
    const isWriting = this.rung > 0 && this.wroteFor > -0.35 && this.sinceKnock === null;
    const cup = new THREE.Vector3(CUP.x + 0.02, CUP.high + 0.06, CUP.z - 0.03);
    const to = isWriting ? PAPER.clone().setY(PAPER.y - DIGIT.high * this.written) : wrong?.at === "cup" ? (wrong.since < RETURNS.takes ? cup : cup.set(CUP.x - 0.16, 0.42, 0.24)) : IDLE;
    for (const axis of ["x", "y", "z"] as const) reach[axis] = approach(reach[axis], to[axis], isWriting ? 11 : 7, dt);
    arm.hand.position.copy(reach);
    const wrist = reach.clone().add(new THREE.Vector3(-0.03, 0.1, 0));
    const across = wrist.clone().sub(SHOULDER);
    const length = Math.min(across.length(), ARM * 1.98);
    const side = new THREE.Vector3(across.y, -across.x, 0).normalize();
    const elbow = SHOULDER.clone().addScaledVector(across, 0.5).addScaledVector(side, Math.sqrt(ARM ** 2 - (length / 2) ** 2));
    for (const [limb, from, end] of [[arm.upper, SHOULDER, elbow], [arm.lower, elbow, wrist]] as const) {
      limb.position.copy(from);
      limb.quaternion.setFromUnitVectors(UP, end.clone().sub(from).normalize());
    }
  }
  override dispose(): void {
    super.dispose();
    this.jury.dispose();
    for (const label of this.labels) label.dispose();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
