import * as THREE from "three";
import { FONTS } from "../../engine/text.ts";
import { board, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

/** The board leans back a little, like a picture on a shelf. Everything on it is measured from its middle. */
const BOARD = { width: 1.02, height: 0.84, thick: 0.06, x: -0.3, y: 0.44, z: -0.12, lean: -0.16 };
const FRONT = BOARD.thick / 2;
const COIN = { radius: 0.325, thick: 0.045 };
/** What it lies in is as deep as it is thick. */
const FLOOR = FRONT - COIN.thick;
const KNOB = 0.062;
/** On the tray beside it, leaning against nothing much. */
const BESIDE = { at: new THREE.Vector3(0.76, COIN.radius + 0.006, 0.05), turn: turned(-0.16, -0.12, 0.1) };
/** One place for every promise, and what lies in them. */
const PLACES = { across: 5, rows: 3, apart: 0.108, radius: 0.043 };
const COINS_THERE = 3;
const COINS_PROMISED = PLACES.across * PLACES.rows;
/** Metres off its place from which everybody can see what is under it. */
const LIFTED = 0.3;

/** From the left, and from the bottom row up. */
const placeOf = (i: number) => new THREE.Vector2(((i % PLACES.across) - (PLACES.across - 1) / 2) * PLACES.apart, (Math.floor(i / PLACES.across) - (PLACES.rows - 1) / 2) * PLACES.apart * 1.2);
const disc = (radius: number, thick: number, bevel = thick * 0.3) => lathed(radius, radius, thick, 48, bevel).rotateX(Math.PI / 2);

async function boardShape(): Promise<THREE.Group> {
  const { width, height, thick } = BOARD;
  const bench = new Workbench("knob puzzle");
  const front = roundedShape(width, height, 0.07);
  front.holes.push(new THREE.Path().absarc(0, 0, COIN.radius + 0.01, 0, Math.PI * 2, true) as THREE.Path);
  bench.add("paint", put(cutOut(front, COIN.thick, 0.008), 0, 0, FLOOR), PAINT.blue, 0.6);
  bench.add("paint", put(board(width, height, thick - COIN.thick, 0.006), 0, 0, -COIN.thick / 2), PAINT.blue, 0.5);
  bench.add("matt", put(disc(COIN.radius + 0.006, 0.004, 0.001), 0, 0, FLOOR), "#fdf1d6");
  // A ring wherever there ought to be a coin.
  for (let i = 0; i < COINS_PROMISED; i++) bench.add("matt", put(plain(new THREE.TorusGeometry(PLACES.radius, 0.0045, 6, 30)), placeOf(i).x, placeOf(i).y, FLOOR + 0.003), "#b7a583");
  for (let i = 0; i < COINS_THERE; i++) {
    const { x, y } = placeOf(i);
    bench.add("gloss", put(disc(PLACES.radius, 0.018), x, y, FLOOR + 0.012), "#f3b52c").add("gloss", put(plain(new THREE.TorusGeometry(PLACES.radius * 0.7, 0.004, 6, 26)), x, y, FLOOR + 0.021), "#c98a1c");
  }
  for (const side of [-1, 1]) bench.add("wood", put(board(0.12, 0.1, 0.3, 0.025), side * (width / 2 - 0.14), -height / 2 + 0.03, -0.02, { tilt: -BOARD.lean }));
  return bench.glue();
}
/** Its middle is the origin. */
async function coinShape(): Promise<THREE.Group> {
  const { radius, thick } = COIN;
  const front = thick / 2;
  const bench = new Workbench("big coin").add("paint", disc(radius, thick, 0.012), PAINT.yellow, 0.3).add("paint", put(plain(new THREE.TorusGeometry(radius - 0.03, 0.011, 8, 56)), 0, 0, front), "#d99a2b", 0.2);
  // A figure one, or nobody would know what it promises.
  bench.add("matt", put(board(0.052, 0.2, 0.012, 0.005), -0.004, 0.07, front + 0.004), "#8a4a1c").add("matt", put(board(0.08, 0.042, 0.012, 0.005), -0.04, 0.15, front + 0.004, { lean: 0.65 }), "#8a4a1c");
  bench.add("wood", put(lathed(0.024, 0.024, 0.07, 18, 0.004), 0, 0, front + 0.03, { tilt: Math.PI / 2 }));
  return bench.add("paint", put(plain(new THREE.SphereGeometry(KNOB, 28, 20)), 0, 0, front + 0.075), PAINT.red, 0.5).glue();
}

/** A big coin with a promise on it, in its own round place, and what lies underneath. Nothing there changes when it is lifted: it was like that before. */
export class KnobPuzzle extends Machine {
  /** Somebody has had it off its place. */
  isLifted = false;
  /** Seconds since then. */
  since = 0;
  private readonly coin: THREE.Object3D;
  private readonly grip: Grip;
  private readonly beside: Socket;
  private readonly home: THREE.Vector3;
  private readonly label: Label;
  private isAtHome = true;

  static async load(sounds: MachineSounds): Promise<KnobPuzzle> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    return new KnobPuzzle(sounds, await boardShape(), await coinShape());
  }
  private constructor(sounds: MachineSounds, body: THREE.Group, coin: THREE.Group) {
    super(sounds);
    const lean = turned(BOARD.lean);
    body.position.set(BOARD.x, BOARD.y, BOARD.z);
    body.quaternion.copy(lean);
    this.group.add(body);
    this.label = new Label([{ text: "ALWAYS ONE", size: 60, font: FONTS.hand, weight: 400 }, { text: "DOLLAR", size: 60, font: FONTS.hand, weight: 400 }], 0.34, 0.145, { background: "#f8edcf", ink: "#3a2a1c", wear: 0.1 }, 0.14);
    this.label.mesh.position.set(0, -0.155, COIN.thick / 2 + 0.013);
    coin.add(this.label.mesh);
    this.home = new THREE.Vector3(0, 0, FLOOR + COIN.thick / 2).applyQuaternion(lean).add(body.position);
    this.coin = this.moving(coin, ...this.home.toArray());
    coin.quaternion.copy(lean);
    // Out of its place first: that is where it goes for whoever only taps it.
    this.beside = { id: "beside", on: this.group, at: BESIDE.at.clone(), turn: BESIDE.turn, accepts: () => this.isAtHome };
    this.sockets.push(this.beside, { id: "place", on: this.group, at: this.home.clone(), turn: lean, snapsWithin: 0.07, accepts: () => !this.isAtHome });
    this.grip = {
      id: "coin", on: this.group, object: coin, radius: 0.24, enabled: false, verb: "carry", mass: 2.6, sockets: this.sockets,
      onDrop: (socket) => {
        if (!socket) return;
        this.isAtHome = socket.id === "place";
        if (this.isAtHome) this.sounds.impact(1.6, 2.6);
      },
    };
    this.grips.push(this.grip);
  }

  open(): void {
    this.grip.enabled = true;
  }
  /** Whoever still has it in their hand lets go of it. */
  close(): void {
    this.grip.enabled = false;
  }
  get next(): Task | null {
    return this.grip.enabled && !this.isLifted ? { do: "carry", grip: this.grip, to: this.beside } : null;
  }
  finish(): void {
    this.isLifted = true;
    this.isAtHome = this.grip.enabled = false;
    this.group.attach(this.coin);
    this.coin.position.copy(BESIDE.at);
    this.coin.quaternion.copy(BESIDE.turn);
  }
  override update(dt: number): void {
    super.update(dt);
    if (this.isLifted) this.since += dt;
    // Held or put down, it can be seen.
    else if (this.coin.position.distanceTo(this.home) > LIFTED) this.isLifted = true;
  }
  override dispose(): void {
    super.dispose();
    this.label.dispose();
  }
}
