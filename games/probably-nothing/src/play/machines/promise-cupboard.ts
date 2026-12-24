import * as THREE from "three";
import { approach, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import { Machine, type MachineSounds } from "./machine.ts";

/** As big as fits between the strings. */
const SIZE = 1.2;
const BODY = { width: 0.98, height: 0.7, depth: 0.32, wall: 0.045, y: 0.06 };
const FRONT = BODY.depth / 2;
const DOOR = { width: 0.88, height: 0.6, thick: 0.028, wide: 1.95 };
/** On the right, so that it never swings in front of the note. */
const HINGE = new THREE.Vector3(DOOR.width / 2, BODY.y + BODY.height / 2, FRONT + DOOR.thick / 2);
/** Where the red ball is on the door, from its hinge. */
const BALL = new THREE.Vector3(0.075 - DOOR.width, -0.02, 0.085);
/** The door is heavier than it looks: it comes a little behind the hand. */
const FOLLOWS = 3.4;
const COIN = 0.078;
/** One place for every promise, in rows from the bottom shelf up, and what stands in them. */
const PLACES = { across: 5, rows: 3 };
export const COINS_THERE = 3;
export const COINS_PROMISED = PLACES.across * PLACES.rows;

const paper = { background: "#f8edcf", ink: "#3a2a1c", wear: 0.1 };
const coin = (radius: number, thick: number) => lathed(radius, radius, thick, 30, thick * 0.3).rotateX(Math.PI / 2);

/** A place for a coin, from the left and from the bottom. */
const placeOf = (i: number) => new THREE.Vector3(((i % PLACES.across) - (PLACES.across - 1) / 2) * 0.17, BODY.y + BODY.wall + COIN + 0.004 + Math.floor(i / PLACES.across) * 0.2, 0);

async function cupboard(): Promise<THREE.Group> {
  const { width, height, depth, wall, y } = BODY;
  const bench = new Workbench("promise cupboard");
  const middle = y + height / 2;
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(wall, height, depth, 0.012), side * (width / 2 - wall / 2), middle, 0), PAINT.teal, 0.7);
    bench.add("wood", put(lathed(0.032, 0.024, y + 0.012, 18), side * (width / 2 - 0.07), y / 2, FRONT - 0.06)).add("wood", put(lathed(0.032, 0.024, y + 0.012, 18), side * (width / 2 - 0.07), y / 2, -FRONT + 0.06));
  }
  for (const up of [0, 1]) bench.add("paint", put(board(width, wall, depth, 0.012), 0, y + wall / 2 + up * (height - wall), 0), PAINT.teal, 0.7);
  bench.add("paint", put(board(width + 0.09, 0.045, depth + 0.07, 0.016), 0, y + height + 0.02, 0), PAINT.cream, 0.8);
  bench.add("matt", put(board(width - wall, height - wall, 0.016, 0.003), 0, middle, -FRONT + 0.012), "#343d68");
  for (let row = 1; row < PLACES.rows; row++) bench.add("paint", put(board(width - wall * 2, 0.018, depth - 0.05, 0.005), 0, placeOf(row * PLACES.across).y - COIN - 0.013, -0.02), PAINT.cream, 0.5);
  // A chalk ring wherever there ought to be a coin.
  for (let i = 0; i < COINS_PROMISED; i++) bench.add("matt", put(plain(new THREE.TorusGeometry(COIN * 0.94, 0.0045, 6, 30)), placeOf(i).x, placeOf(i).y, -FRONT + 0.022), "#a9b2d6");
  for (let i = 0; i < COINS_THERE; i++) {
    const { x, y: up } = placeOf(i);
    bench.add("gloss", put(coin(COIN, 0.022), x, up, -0.05, { tilt: -0.12 }), "#f3b52c").add("gloss", put(plain(new THREE.TorusGeometry(COIN * 0.72, 0.005, 6, 26)), x, up + 0.001, -0.037, { tilt: -0.12 }), "#c98a1c");
  }
  return bench.glue();
}

/** Its hinge is the origin. A very big coin is stuck to the front, and it is only card. */
async function door(): Promise<THREE.Group> {
  const { width, height, thick } = DOOR;
  const bench = new Workbench("promise door");
  bench.add("paint", put(board(width, height, thick, 0.01), -width / 2, 0, 0), PAINT.cream, 0.7);
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(width, 0.05, thick + 0.012, 0.008), -width / 2, side * (height / 2 - 0.025), 0), PAINT.pink, 0.6).add("paint", put(board(0.05, height, thick + 0.012, 0.008), -width / 2 + side * (width / 2 - 0.025), 0, 0), PAINT.pink, 0.6);
    bench.add("gold", put(lathed(0.014, 0.014, 0.08, 12, 0.003), 0, side * height * 0.32, thick / 2), "#d8a848");
  }
  const [x, y, z] = [0.03 - width / 2, 0.035, thick / 2];
  bench.add("paint", put(coin(0.2, 0.014), x, y, z + 0.012), PAINT.yellow, 0.2).add("matt", put(plain(new THREE.TorusGeometry(0.17, 0.007, 6, 44)), x, y, z + 0.018), "#c98a1c");
  // The figure one, cut out of paper.
  bench.add("matt", put(board(0.045, 0.19, 0.008, 0.003), x + 0.008, y + 0.02, z + 0.022), "#8a4a1c").add("matt", put(board(0.07, 0.036, 0.008, 0.003), x - 0.025, y + 0.09, z + 0.0225, { lean: 0.65 }), "#8a4a1c").add("matt", put(board(0.13, 0.034, 0.008, 0.003), x + 0.008, y - 0.075, z + 0.023), "#8a4a1c");
  for (const side of [-1, 1]) bench.add("matt", put(board(0.09, 0.036, 0.003, 0.001), x + side * 0.165, y + 0.125, z + 0.021, { lean: -side * 0.75 }), "#e9d9a6");
  bench.add("wood", put(lathed(0.012, 0.012, 0.075, 12, 0.003), BALL.x, BALL.y, BALL.z - 0.045, { tilt: Math.PI / 2 }));
  bench.add("paint", put(lathed(0.032, 0.032, 0.014, 22), BALL.x, BALL.y, thick / 2 + 0.009, { tilt: Math.PI / 2 }), PAINT.cream, 0.3);
  bench.add("paint", put(plain(new THREE.SphereGeometry(0.046, 22, 16)), BALL.x, BALL.y, BALL.z), PAINT.red, 0.5);
  return bench.glue();
}

/** A small cupboard with a promise on its door, and what there is behind it. Nothing in it moves when it is opened: it was like that before. */
export class PromiseCupboard extends Machine {
  /** Pulled all the way. */
  isOpen = false;
  /** Seconds since then. */
  since = 0;
  private readonly door: THREE.Group;
  private readonly label: Label;
  private wanted = 0;
  private turn = 0;

  static async load(sounds: MachineSounds): Promise<PromiseCupboard> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    return new PromiseCupboard(sounds, await cupboard(), await door());
  }
  private constructor(sounds: MachineSounds, body: THREE.Group, front: THREE.Group) {
    super(sounds);
    this.group.scale.setScalar(SIZE);
    this.group.add(body);
    this.label = new Label([{ text: "ALWAYS ONE DOLLAR", size: 54, font: FONTS.hand, weight: 400 }], 0.47, 0.072, paper, 0.14);
    this.label.mesh.position.set(0.03 - DOOR.width / 2, -0.215, DOOR.thick / 2 + 0.012);
    this.label.mesh.rotation.z = -0.02;
    front.add(this.label.mesh);
    this.door = front;
    // In a holder, because hands move whatever is right on the machine along with them.
    this.moving(new THREE.Group().add(front), ...HINGE.toArray());
    this.grips.push({
      id: "door", on: this.group, object: this.door, radius: 0.12, enabled: false, verb: "pull", springsBack: false,
      path: (t) => BALL.clone().applyAxisAngle(UP, t * DOOR.wide).add(HINGE),
      onMove: (t) => {
        if (this.wanted === 0) this.sounds.creak(2.4);
        this.wanted = t;
      },
      onDone: () => (this.isOpen = true),
    });
  }

  open(): void {
    this.grips[0]!.enabled = !this.isOpen;
  }
  finish(): void {
    this.isOpen = true;
    this.wanted = this.turn = 1;
    this.door.rotation.y = DOOR.wide;
  }
  /** How much of the inside can be seen, 0 to 1. */
  get shown(): number {
    return smoothstep(0.15, 0.8, this.turn);
  }
  override update(dt: number): void {
    super.update(dt);
    if (this.isOpen) this.since += dt;
    this.turn = approach(this.turn, this.wanted, FOLLOWS, dt);
    this.door.rotation.y = this.turn * DOOR.wide;
  }
  override dispose(): void {
    super.dispose();
    this.label.dispose();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
