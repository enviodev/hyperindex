import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { place } from "../../world/assets.ts";
import { board, cutOut, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Jury, JUROR_TALL } from "./jury.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const CELL = { side: 0.36, apart: 0.42, y: 0.56 };
/** A square goes in with a few millimetres to spare. */
const SPARE = 0.012;
const BOARD = { width: 1.86, height: 0.86, depth: 0.1, z: -0.16 };
const FRONT = BOARD.z + BOARD.depth / 2;
const BLOCK = { side: CELL.side - SPARE, depth: 0.18 };
/** Where the middle of a block is once it is in, and where it waits to go in. */
const IN = FRONT + 0.03 - BLOCK.depth / 2;
const BEFORE = FRONT + BLOCK.depth / 2 + 0.035;
/** How wide the frame of the hole is. */
const FRAME = 0.027;
const ROUND = 0.235;
const TRIANGLE = 0.225;
/** Those that were there before anybody came, from the oldest on. The hole is after them. */
const OLD = [PAINT.teal, PAINT.navy, PAINT.green] as const;
const CELLS = OLD.length + 1;
const cellX = (i: number) => (i - (CELLS - 1) / 2) * CELL.apart;
const HOLE = new THREE.Vector3(cellX(OLD.length), CELL.y, BEFORE);
/** Where they stand on the tray. Nothing stands before the hole, and the one that everybody tries first is next to it. */
const HOMES = { square: new THREE.Vector3(-0.9, BLOCK.side / 2, 0.16), triangle: new THREE.Vector3(-0.47, TRIANGLE / 2, 0.17), round: new THREE.Vector3(0.02, ROUND, 0.16) };
const JURY = [-0.5, 0.06, HOLE.x].map((x) => new THREE.Vector3(x, BOARD.height, BOARD.z));
const BULBS = 8;
const RAT_SCALE = 6.6;
/** The street rat is nearly black, and here he has to be seen from three metres away. */
const RAT_LIGHTER = 3.2;
const LAMP = new THREE.Color("#ffb65a");

export type ShapeId = keyof typeof HOMES;
/** Seconds after a shape has come to the hole. */
const ROUND_TRIES = { bonk: 0.1, again: 0.42, puzzled: 0.62, up: 0.85, sits: 1.25, rolls: 2.25, over: 2.3 };
const TRIANGLE_TRIES = { turns: 0.12, turn: 0.24, pokes: 0.98, stuck: 1.1, falls: 1.95, over: 2 };
/** Long enough for everybody to have heard it, before anything else happens. */
const SQUARE_GOES = { in: 0.12, light: 0.55, lit: 1.75 };
const RAT = { comes: 1.35, there: 2.05, pulls: 2.2, letsGo: 3.5, lands: 3.72, leaves: 4.05, gone: 4.75, settled: 4.3 };
const ALONG = { from: 1.75, stands: HOLE.x + 0.24, out: FRONT + 0.2 };
/** What he gets hold of: the edge on his side, which stands out a little. */
const EDGE = new THREE.Vector3(HOLE.x + BLOCK.side / 2 - 0.03, CELL.y - 0.06, IN + BLOCK.depth / 2 + 0.05);

const hole = (x: number, y: number) => new THREE.Path([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector2(x + (a! * CELL.side) / 2, y + (b! * CELL.side) / 2)));
const triangleShape = () => {
  const shape = new THREE.Shape();
  for (let i = 0; i < 3; i++) {
    const angle = Math.PI / 2 + (i / 3) * Math.PI * 2;
    shape[i ? "lineTo" : "moveTo"](Math.cos(angle) * TRIANGLE, Math.sin(angle) * TRIANGLE);
  }
  return shape.closePath() as THREE.Shape;
};
function face(bench: Workbench, eyes: readonly number[], { size, y, z }: { size: number; y: number; z: number }): Workbench {
  for (const x of eyes) {
    bench.add("gloss", put(plain(new THREE.SphereGeometry(size, 20, 14).scale(1, 1.12, 0.35)), x, y, z), "#fffaf0");
    bench.add("gloss", put(plain(new THREE.SphereGeometry(size * 0.5, 16, 10).scale(1, 1.1, 0.4)), x, y, z + size * 0.27), "#17120f");
  }
  return bench.add("matt", put(plain(new THREE.TorusGeometry(size * 0.75, size * 0.17, 6, 16, Math.PI)), 0, y - size * 1.35, z + 0.002, { lean: Math.PI }), "#5b2c1e");
}
const square = (color: string) => {
  const front = BLOCK.depth / 2;
  const bench = new Workbench(`square ${color}`).add("paint", put(board(BLOCK.side, BLOCK.side, BLOCK.depth, 0.018), 0, 0, 0), color, 0.5);
  return face(bench, [-0.062, 0.062], { size: 0.034, y: 0.03, z: front }).glue();
};
/** Red, with one eye. Nothing else on the line looks like it, so that it is known again at the very end. */
export const roundBlock = (): Promise<THREE.Group> => {
  const depth = 0.15;
  const bench = new Workbench("round").add("paint", put(lathed(ROUND, ROUND, depth, 48, 0.018), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.red, 0.5);
  return face(bench, [0], { size: 0.068, y: 0.045, z: depth / 2 }).glue();
};
const triangle = () => face(new Workbench("triangle").add("paint", put(cutOut(triangleShape(), 0.15, 0.014), 0, 0, -0.075), PAINT.yellow, 0.5), [-0.034, 0.034], { size: 0.028, y: 0.012, z: 0.075 }).glue();

interface Shape {
  id: ShapeId;
  object: THREE.Object3D;
  grip: Grip;
}
type Parts = Record<"wall" | "round" | "triangle" | "square" | "rat", THREE.Group> & { old: THREE.Group[]; jury: Jury };

/** A board with one square hole in it, and three blocks. One of them is square. */
export class ShapeSorter extends Machine {
  /** Where the light is that runs through the blocks once the new one is in, from 0 to 1. Null: nowhere. */
  light: number | null = null;
  isIn = false;
  /** Whoever has been tried, in the order they were tried in. */
  readonly tried: ShapeId[] = [];
  private readonly wall: THREE.Group;
  private readonly old: THREE.Group[];
  private readonly shapes: Record<ShapeId, Shape>;
  private readonly jury: Jury;
  private readonly rat: THREE.Object3D;
  private readonly ratBody: THREE.Group;
  private readonly bulbs: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly warmth = Array.from({ length: BULBS }, () => 0);
  private readonly hole: Socket;
  private trying: ShapeId | null = null;
  private since = 0;
  private knocked = 9;
  private isOpen = false;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<ShapeSorter> {
    const wall = new Workbench("intelligence test");
    const shape = roundedShape(BOARD.width, BOARD.height, 0.05);
    for (let i = 0; i < CELLS; i++) shape.holes.push(hole(cellX(i), CELL.y - BOARD.height / 2));
    wall.add("paint", put(cutOut(shape, BOARD.depth, 0.01), 0, BOARD.height / 2, BOARD.z - BOARD.depth / 2), PAINT.cream, 0.6);
    // What is behind the hole is dark, and as far away as the block is deep.
    wall.add("matt", put(board(BOARD.width - 0.06, 0.48, 0.02, 0.004), 0, CELL.y, IN - BLOCK.depth / 2 - 0.02), "#2a1a14");
    for (const side of [-1, 1]) wall.add("paint", put(board(0.05, 0.48, 0.12, 0.008), side * (BOARD.width / 2 - 0.05), CELL.y, IN - 0.02), PAINT.navy, 0.4);
    // The hole has a frame in the colour of what goes into it.
    const frame = roundedShape(CELL.side + FRAME * 2, CELL.side + FRAME * 2, 0.02);
    frame.holes.push(hole(0, 0));
    wall.add("paint", put(cutOut(frame, 0.026, 0.006), HOLE.x, CELL.y, FRONT - 0.004), PAINT.orange, 0.3);
    for (const side of [-1, 1]) wall.add("paint", put(board(0.12, 0.09, 0.34, 0.02), side * 0.74, 0.045, BOARD.z), PAINT.navy, 0.5);
    const [made, rat, jury, old, ...shapes] = await Promise.all([wall.glue(), place("street_rat", { scale: RAT_SCALE }), Jury.load(JURY, isCalm), Promise.all(OLD.map(square)), square(PAINT.orange), triangle(), roundBlock()]);
    return new ShapeSorter(sounds, isCalm, { wall: made, rat, jury, old, square: shapes[0], triangle: shapes[1], round: shapes[2] });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, { wall, rat, jury, old, ...shapes }: Parts) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.jury = jury;
    this.wall = this.moving(wall);
    this.old = old.map((object, i) => this.moving(object, cellX(i), CELL.y, IN));
    this.group.add(jury.group);
    this.hole = { id: "hole", on: this.group, at: HOLE.clone(), snapsWithin: 0.06, accepts: () => this.isOpen && !this.isIn };
    this.sockets.push(this.hole);
    this.shapes = { square: this.shape("square", shapes.square), triangle: this.shape("triangle", shapes.triangle), round: this.shape("round", shapes.round) };

    // He is turned round the tip of his nose, which is what holds him.
    const box = new THREE.Box3().setFromObject(rat);
    this.ratBody = rat;
    if (!box.isEmpty()) rat.position.set(0, -(box.min.y + box.max.y) / 2, -box.max.z);
    this.rat = this.moving(new THREE.Group().add(rat));
    this.rat.visible = false;
    this.rat.rotation.set(0, -Math.PI / 2, 0, "YXZ");
    rat.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const material = (node.material as THREE.MeshStandardMaterial).clone();
      material.color.multiplyScalar(RAT_LIGHTER);
      node.material = material;
    });

    this.bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.017, 14, 10), new THREE.MeshBasicMaterial(), BULBS);
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < BULBS; i++) this.bulbs.setMatrixAt(i, matrix.makeTranslation(this.alongAt((i + 0.5) / BULBS), CELL.y + CELL.side / 2 + 0.068, FRONT + 0.012));
    this.bulbs.frustumCulled = false;
    this.group.add(this.bulbs);
    this.glow(0);
  }
  private shape(id: ShapeId, object: THREE.Group): Shape {
    this.moving(object, ...HOMES[id].toArray());
    const grip: Grip = {
      id, on: this.group, object, radius: 0.17, enabled: false, verb: "carry", mass: 1.4, sockets: this.sockets,
      onDrop: (socket) => socket && this.try(id),
    };
    this.grips.push(grip);
    return { id, object, grip };
  }
  private alongAt(share: number): number {
    return (share - 0.5) * CELLS * CELL.apart;
  }

  /** From now on they can be picked up. */
  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.offer();
  }
  private offer(): void {
    for (const { grip, id } of Object.values(this.shapes)) grip.enabled = this.isOpen && !this.isIn && this.trying !== id && !this.isMoving(grip.object);
  }
  /** What somebody who knows would do. */
  get next(): { do: "carry"; grip: Grip; to: Socket } | null {
    const { grip } = this.shapes.square;
    return grip.enabled ? { do: "carry", grip, to: this.hole } : null;
  }
  /** Nothing more comes of it. */
  get isOver(): boolean {
    return this.isIn && this.since >= RAT.settled;
  }
  applaud(): void {
    this.jury.clap();
  }
  /** Where the light is, in the group: a little in front. */
  lightAt(into: THREE.Vector3): THREE.Vector3 {
    return into.set(this.alongAt(this.light ?? 0), CELL.y, FRONT + 0.35);
  }

  private try(id: ShapeId): void {
    // Whoever is still trying makes room.
    if (this.trying) this.giveUp(this.trying);
    this.tried.push(id);
    this.trying = id;
    this.since = 0;
    if (id === "square") this.isIn = true;
    this.offer();
  }
  private giveUp(id: ShapeId): void {
    this.trying = null;
    this.jury.isPuzzled = false;
    const { object } = this.shapes[id];
    object.scale.setScalar(1);
    this.send(object, HOMES[id], { seconds: 0.5, hop: 0.1, then: () => {
      this.sounds.impact(1.4, 2.4);
      this.offer();
    } });
  }
  /** The board has been hit. */
  private knock(strength: number): void {
    this.knocked = 0;
    this.sounds.impact(2.5, strength, "box");
    this.sounds.tock(0, strength / 6);
    this.jury.jump();
  }
  /** In, lit, and nobody pulling at it, whoever did it. */
  finish(): void {
    for (const id of ["round", "triangle"] as const) {
      this.stop(this.shapes[id].object);
      this.stand(this.shapes[id].object, HOMES[id]);
    }
    const { object } = this.shapes.square;
    this.stop(object);
    this.stand(object, HOLE.clone().setZ(IN));
    this.isIn = true;
    this.trying = null;
    this.since = RAT.gone;
    this.light = null;
    this.rat.visible = this.jury.isPuzzled = false;
    this.offer();
  }
  private stand(object: THREE.Object3D, at: THREE.Vector3): void {
    this.group.attach(object);
    object.position.copy(at);
    object.quaternion.identity();
    object.scale.setScalar(1);
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.since;
    this.since += dt;
    this.knocked += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.trying === "round") this.tryRound(at);
    else if (this.trying === "triangle") this.tryTriangle(at);
    if (this.isIn) {
      this.tryNothingMore(at);
      this.visit(at, dt);
    }
    this.wall.rotation.x = this.sway * Math.sin(this.knocked * 38) * 0.022 * Math.exp(-this.knocked * 9);
    this.jury.watching = this.watched();
    this.jury.update(dt);
    this.glow(dt);
  }
  private watched(): THREE.Vector3 | null {
    const { trying, since } = this;
    if (this.isIn) return since < RAT.comes || since > RAT.leaves ? (since > RAT.gone ? null : HOLE) : this.rat.position;
    if (trying) return trying === "round" && since > ROUND_TRIES.up ? null : HOLE;
    // Whatever is in somebody's hand, all the way.
    const carried = Object.values(this.shapes).find(({ id, object }) => object.position.distanceTo(HOMES[id]) > 0.06);
    return carried?.object.position ?? null;
  }

  /** It is far too big, twice. Then it sits on somebody's head, and that is how it stays for a while. */
  private tryRound(at: (moment: number) => boolean): void {
    const { since, sway } = this;
    const { object } = this.shapes.round;
    const { bonk, again, puzzled, up, sits, rolls, over } = ROUND_TRIES;
    if (at(bonk)) this.knock(3.6);
    if (at(again)) this.knock(5);
    if (at(puzzled)) this.jury.isPuzzled = true;
    if (since < up) {
      const push = (moment: number, back: number) => smoothstep(moment - 0.1, moment, since) * (1 - smoothstep(moment, moment + 0.16, since) * back);
      const reach = since < 0.27 ? push(bonk, 1) : push(again, 0.4);
      object.position.set(HOLE.x, HOLE.y, BEFORE - reach * 0.05);
      const flat = sway * (Math.exp(-Math.max(0, since - bonk) * 22) * Number(since >= bonk) + Math.exp(-Math.max(0, since - again) * 18) * Number(since >= again));
      object.scale.set(1 + flat * 0.07, 1 + flat * 0.07, 1 - flat * 0.25);
      return;
    }
    object.scale.setScalar(1);
    const top = new THREE.Vector3(JURY[2]!.x + 0.01, BOARD.height + JUROR_TALL + 0.06, BOARD.z + 0.02);
    if (at(up)) {
      this.sounds.boing(0.6, 1.2);
      this.send(object, top, { seconds: sits - up, hop: 0.24, turn: turned(-1.12, 0, 0.16), then: () => this.sounds.tock(2) });
    }
    if (at(sits + 0.05)) this.jury.jump();
    if (since > sits + 0.05 && since < rolls) object.quaternion.copy(turned(-1.12 + Math.sin(since * 6) * 0.03 * sway, 0, 0.16 + smoothstep(rolls - 0.5, rolls, since) * 0.4));
    if (at(over)) this.giveUp("round");
  }
  /** Perhaps the other way round? It has one corner that is nearly right. */
  private tryTriangle(at: (moment: number) => boolean): void {
    const { since, sway } = this;
    const { object } = this.shapes.triangle;
    const { turns, turn, pokes, stuck, falls, over } = TRIANGLE_TRIES;
    let lean = 0;
    for (let i = 0; i < 3; i++) {
      const from = turns + i * (turn + 0.04);
      if (at(from)) this.sounds.tock(i);
      lean += smoothstep(from, from + turn * 0.6, since) * (Math.PI / 3);
    }
    const poke = smoothstep(pokes, stuck, since);
    const slips = smoothstep(falls - 0.12, falls, since);
    if (at(stuck)) {
      this.knock(3);
      this.sounds.scrape();
      this.jury.isPuzzled = true;
    }
    if (at(stuck + 0.4)) this.sounds.creak(0.5);
    // The corner goes in as far as it can, and it hangs there and looks at everybody.
    const hangs = Math.sin((since - stuck) * 17) * 0.05 * Math.exp(-Math.max(0, since - stuck) * 3) * sway * poke;
    object.position.set(HOLE.x, HOLE.y + poke * 0.05 - slips * 0.12, BEFORE - poke * 0.05 + slips * 0.1);
    object.quaternion.copy(turned(0, 0, lean)).premultiply(turned(poke * 0.62 + hangs, 0, 0));
    if (at(falls)) this.sounds.pop(0.8);
    if (at(over)) this.giveUp("triangle");
  }
  /** Slowly, slowly, and then all at once. After that it is one of them. */
  private tryNothingMore(at: (moment: number) => boolean): void {
    const { since, sway } = this;
    const { object } = this.shapes.square;
    if (at(SQUARE_GOES.in)) {
      this.knock(6);
      this.sounds.thump();
    }
    const went = Math.min(1, since / SQUARE_GOES.in) ** 2;
    const after = Math.max(0, since - SQUARE_GOES.in);
    const flat = since < SQUARE_GOES.in ? 0 : Math.exp(-after * 16) * Math.cos(after * 30) * sway;
    object.position.set(HOLE.x, HOLE.y, BEFORE + (IN - BEFORE) * went);
    object.quaternion.identity();
    object.scale.set(1 - flat * 0.03, 1 - flat * 0.03, 1 + flat * 0.12);

    const share = (since - SQUARE_GOES.light) / (SQUARE_GOES.lit - SQUARE_GOES.light);
    this.light = share >= 0 && share < 1 ? share : null;
    for (const [i, block] of [...this.old, object].entries()) {
      const from = SQUARE_GOES.light + ((i + 0.5) / CELLS) * (SQUARE_GOES.lit - SQUARE_GOES.light);
      if (at(from)) this.sounds.tock(i);
      block.position.z += (i < OLD.length ? IN - block.position.z : 0) + Math.sin(clamp((since - from) / 0.32, 0, 1) * Math.PI) * 0.035 * sway;
    }
    if (at(SQUARE_GOES.lit)) this.sounds.bell(0.35);
  }
  /** Somebody wants it back. He pulls until his feet leave the floor, and it doesn't move at all. */
  private visit(at: (moment: number) => boolean, dt: number): void {
    const { rat, since, sway } = this;
    rat.visible = since > RAT.comes && since < RAT.gone;
    if (!rat.visible) return;
    const [inward, outward] = [smoothstep(RAT.comes, RAT.there, since), smoothstep(RAT.leaves, RAT.gone, since)];
    const isRunning = since < RAT.there || since > RAT.leaves;
    const floor = 0.1;
    const holds = smoothstep(RAT.there, RAT.pulls, since) * (1 - smoothstep(RAT.letsGo, RAT.lands, since));
    const pulls = smoothstep(RAT.pulls, RAT.pulls + 0.45, since) * (1 - smoothstep(RAT.letsGo, RAT.lands, since));
    const runs = isRunning ? Math.abs(Math.sin(since * 24)) * 0.02 * sway : 0;
    rat.position.set(ALONG.from + (ALONG.stands - ALONG.from) * (inward - outward), floor + runs, ALONG.out).lerp(EDGE, holds);
    rat.rotation.y = approach(rat.rotation.y, since < RAT.leaves ? -Math.PI / 2 : Math.PI / 2, 14, dt);
    // Level with the ground, and then some.
    rat.rotation.x = holds * -1.15 + pulls * (1.2 + Math.sin(since * 13) * 0.12 * sway);
    rat.rotation.z = pulls * Math.sin(since * 11) * 0.2 * sway;
    this.ratBody.scale.z = RAT_SCALE * (1 + pulls * 0.22);
    if (at(RAT.comes + 0.1)) this.sounds.squeak(1.6);
    if (at(RAT.pulls)) this.sounds.creak(1.2);
    if (at(RAT.pulls + 0.7)) this.sounds.squeak(1.9);
    if (at(RAT.letsGo)) this.sounds.boing(0.5, 1.5);
    if (at(RAT.lands)) this.sounds.thump(0.6);
    if (at(RAT.leaves)) this.sounds.squeak(1.4);
  }

  private glow(dt: number): void {
    const color = new THREE.Color();
    const isLit = this.isIn && this.since > SQUARE_GOES.light;
    for (let i = 0; i < BULBS; i++) {
      const at = (i + 0.5) / BULBS;
      const near = this.light === null ? 0 : clamp(1 - Math.abs(this.light - at) * 6, 0, 1);
      this.warmth[i] = approach(this.warmth[i]!, isLit && (this.light === null || this.light >= at) ? 0.6 : 0.03, 12, dt);
      this.bulbs.setColorAt(i, color.copy(LAMP).multiplyScalar((this.warmth[i]! + near * 1.2) * 2.4));
    }
    this.bulbs.instanceColor!.needsUpdate = true;
  }
  override dispose(): void {
    super.dispose();
    this.jury.dispose();
    this.bulbs.dispose();
    this.bulbs.material.dispose();
  }
}
