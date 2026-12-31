import * as THREE from "three";
import { HALL_LENGTH } from "./hall-light.ts";
import { line } from "./line.ts";

/** One thing in a hall. */
export interface Standing<Kind> {
  kind: Kind;
  matrix: THREE.Matrix4;
  color: THREE.Color;
  /** What its material asks for: see `EXTRAS` in toys.ts. */
  extra: readonly number[];
  /** Somebody may move it, by writing on its matrix. */
  isLoose?: boolean;
}

/** All of one kind that stand in one hall, as numbers that are copied straight into what the graphics card gets. */
export class PackedKind<Kind = unknown> {
  readonly kind: Kind;
  readonly count: number;
  /** One number for each piece as it stands there, and never the same for two: this for the first of them, and one more for the next. */
  firstNumber = 0;
  /** Sixteen numbers for each, three, and as many as its material asks for. */
  readonly matrices: Float32Array;
  readonly colors: Float32Array;
  readonly extras: Float32Array;
  readonly numbersOfExtra: number;
  /** What each of them is in, in the world, where the line has taken it: as many spheres for each, three numbers for the middle and one for the radius. Null until somebody has said what shape that is. */
  spheres: Float32Array | null = null;
  private readonly bend: Bend;
  private shape: THREE.Box3 | null = null;
  private swing = 0;

  constructor(kind: Kind, standing: readonly Standing<Kind>[], bend: Bend) {
    this.kind = kind;
    this.bend = bend;
    this.count = standing.length;
    this.giveNumbers();
    this.numbersOfExtra = standing[0]?.extra.length ?? 0;
    this.matrices = new Float32Array(this.count * 16);
    this.colors = new Float32Array(this.count * 3);
    this.extras = new Float32Array(this.count * this.numbersOfExtra);
    for (const [i, { matrix, color, extra }] of standing.entries()) {
      this.matrices.set(matrix.elements, i * 16);
      this.colors[i * 3] = color.r;
      this.colors[i * 3 + 1] = color.g;
      this.colors[i * 3 + 2] = color.b;
      this.extras.set(extra, i * this.numbersOfExtra);
    }
  }
  /** `shape` is what one of them fills where it was modelled, and `swing` how many metres the air moves it. */
  measure(shape: THREE.Box3, swing: number): void {
    if (this.spheres) return;
    [this.shape, this.swing] = [shape, swing];
    let many = 1;
    for (let i = 0; i < this.count; i++) {
      this.edgesOf(i);
      const long = Math.max(edges.x, edges.y, edges.z), second = edges.x + edges.y + edges.z - long - Math.min(edges.x, edges.y, edges.z);
      many = Math.max(many, Math.min(MOST_SPHERES, Math.ceil(long / Math.max(second, 1e-3) - 0.25)));
    }
    this.spheres = new Float32Array(this.count * many * 4);
    for (let i = 0; i < this.count; i++) this.measureOne(i);
  }
  /** True if it isn't where it was. */
  move(i: number, { elements }: THREE.Matrix4): boolean {
    const { matrices } = this;
    let hasMoved = false;
    for (let j = 0; j < 16; j++) hasMoved ||= matrices[i * 16 + j] !== Math.fround(elements[j]!);
    if (!hasMoved) return false;
    for (let j = 0; j < 16; j++) matrices[i * 16 + j] = elements[j]!;
    if (this.spheres) this.measureOne(i);
    this.giveNumbers();
    return true;
  }
  private giveNumbers(): void {
    this.firstNumber = given;
    given += this.count;
  }
  /** Leaves in `edges` how long it is each way, and in `matrix` where it stands. */
  private edgesOf(i: number): void {
    const { elements: m } = matrix.fromArray(this.matrices, i * 16), { min, max } = this.shape!;
    edges.set((max.x - min.x) * Math.hypot(m[0]!, m[1]!, m[2]!), (max.y - min.y) * Math.hypot(m[4]!, m[5]!, m[6]!), (max.z - min.z) * Math.hypot(m[8]!, m[9]!, m[10]!));
  }
  /** A box is cut into slices the long way, and there is a sphere round each. One round a plank would have most of a hall in it. */
  private measureOne(i: number): void {
    const { count, bend } = this, shape = this.shape!, spheres = this.spheres!, many = spheres.length / count / 4, { center } = sphere;
    this.edgesOf(i);
    const long = edges.x >= Math.max(edges.y, edges.z) ? "x" : edges.y >= edges.z ? "y" : "z";
    edges[long] /= many;
    for (let slice = 0; slice < many; slice++) {
      shape.getCenter(center);
      center[long] = shape.min[long] + ((slice + 0.5) / many) * (shape.max[long] - shape.min[long]);
      center.applyMatrix4(matrix);
      sphere.radius = edges.length() / 2;
      const radius = bend.reachOf(sphere) + this.swing;
      if (line.on) line.toWorld(center, center);
      center.toArray(spheres, (i * many + slice) * 4);
      // Half a millimetre for the numbers being short ones.
      spheres[(i * many + slice) * 4 + 3] = radius + 5e-4;
    }
  }
}
/** The most spheres that a long thing is told by. */
const MOST_SPHERES = 4;

/** Metres between two places at which it is asked how the line goes on. */
const STEP = 0.5;
/** How far the largest thing of a hall sticks out of it. */
const BESIDE = 6;
/** How much further than where it was modelled something in one hall may reach once the line has bent it. */
export class Bend {
  /** The most it turns, in radians a metre, and the most that its middle strays from going straight on, in metres a metre. */
  private readonly turns: number = 0;
  private readonly strays: number = 0;
  constructor(hall: number) {
    if (!line.on) return;
    let [turns, strays] = [0, 0];
    const start = BESIDE - hall * HALL_LENGTH;
    for (let z = start; z > start - HALL_LENGTH - 2 * BESIDE; z -= STEP) {
      line.at(z, here);
      line.at(z - STEP, there);
      turns = Math.max(turns, here.turn.angleTo(there.turn) / STEP);
      strays = Math.max(strays, there.position.distanceTo(on.set(0, 0, -STEP).applyQuaternion(here.turn).add(here.position)) / STEP);
    }
    [this.turns, this.strays] = [turns, strays];
  }
  /** A slice of it that is `d` metres from its middle has turned by `d` times the turn, about a point as far off as the line is, and strays by half the square of it. */
  reachOf({ center: { x, y }, radius }: THREE.Sphere): number {
    return radius * (1 + this.strays + this.turns * (Math.hypot(x, y) + 1.5 * radius));
  }
}

/** Everything that a hall is built of and what is in it. It is packed once, and again when the hall has changed. */
export class PackedHall<Kind = unknown> {
  readonly kinds: readonly PackedKind<Kind>[];
  private readonly loose: readonly { matrix: THREE.Matrix4; packed: PackedKind<Kind>; at: number }[];
  constructor(hall: number, standing: readonly Standing<Kind>[]) {
    const bend = new Bend(hall), byKind = new Map<Kind, Standing<Kind>[]>();
    for (const one of standing) {
      const alike = byKind.get(one.kind);
      if (alike) alike.push(one);
      else byKind.set(one.kind, [one]);
    }
    this.kinds = [...byKind].map(([kind, all]) => new PackedKind(kind, all, bend));
    this.loose = this.kinds.flatMap((packed) => byKind.get(packed.kind)!.flatMap(({ matrix, isLoose }, at) => (isLoose ? [{ matrix, packed, at }] : [])));
  }
  /** Takes over where somebody has put the things on its shelves, and tells of which kind they are. */
  follow(hasMoved: (packed: PackedKind<Kind>) => void): void {
    for (let i = 0; i < this.loose.length; i++) {
      const { matrix, packed, at } = this.loose[i]!;
      if (packed.move(at, matrix)) hasMoved(packed);
    }
  }
}

let given = 1;
const sphere = new THREE.Sphere();
const matrix = new THREE.Matrix4();
const edges = new THREE.Vector3();
const on = new THREE.Vector3();
const [here, there] = [0, 1].map(() => ({ position: new THREE.Vector3(), turn: new THREE.Quaternion() })) as [ReturnType<typeof line.at>, ReturnType<typeof line.at>];
