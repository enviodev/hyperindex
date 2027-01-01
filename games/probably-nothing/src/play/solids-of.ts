import * as THREE from "three";
import { clamp } from "../engine/math.ts";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { type Glued, piecesOf } from "../world/workshop.ts";

// What a toy lands on, worked out from what is drawn and not from a list that somebody keeps beside it: each piece that a
// thing was glued together from is a box, or a ball, or as many boxes as it takes if it is round, hollow or bent.

/** A box, or a ball if it says so. In the space of the shape that it was read from. */
export interface SolidPiece {
  half: THREE.Vector3;
  at: THREE.Vector3;
  turn: THREE.Quaternion;
  isBall?: true;
  madeOf: MadeOf;
}
const SOUNDS_LIKE: Partial<Record<Glued, MadeOf>> = { card: "box", paper: "paper", gold: "brass", rug: "felt", felt: "felt", cloth: "felt", knit: "felt", plush: "felt", velvet: "felt", gingham: "felt", tartan: "felt", denim: "felt" };
/** Half of the longest side of what is too small for a toy to feel. */
const FELT_FROM = 0.03;
/** A string or a wire is thinner than this, whichever way it goes. */
const WIRE = 0.02;
/** The share of its box that something fills which is taken for one. */
const IS_A_BOX = 0.88;
/** How many boxes, turned about the same axis, something round is made of: with n of them it has 2n sides. The wider, the more. */
const SIDES = [{ upTo: 0.07, boxes: 1 }, { upTo: 0.3, boxes: 3 }, { upTo: Infinity, boxes: 4 }] as const;
/** Of anything else: how many boxes at most, by half of its longest side, and the share of them that may be air. */
const CUTS = [{ upTo: 0.08, boxes: 2 }, { upTo: 0.2, boxes: 5 }, { upTo: Infinity, boxes: 12 }] as const;
const AIR = 0.12;
/** What is filled less than this has walls, and needs so many times as many. */
const HOLLOW = { below: 0.3, times: 4 };
/** Metres that each side of them may go in, so that together they are as much as the shape. */
const GOES_IN = 0.012;
/** So many small things on one thing are a heap, which is cut up as if it were one. What is small is told by half of the longest side: where there are very many, larger ones are, too. */
const HEAP = { from: 14, boxes: 32, small: 0.12, many: 60, ofMany: 0.3 };
/** Such a shape is looked at in so many cells along its longest side, and none of them is smaller than this. */
const CELLS = { many: 28, least: 0.008 };
const AXES = [0, 1, 2] as const;
type Axis = (typeof AXES)[number];

const known = new WeakMap<THREE.BufferGeometry, readonly SolidPiece[]>();
/** Worked out once for each shape. */
export function solidsOf(geometry: THREE.BufferGeometry): readonly SolidPiece[] {
  const reading = readingOf(geometry);
  for (;;) {
    const { done, value } = reading.next();
    if (done) return value;
  }
}
/** The same a little at a time, for a large shape takes longer than a picture. Each turn tells how much was looked at in it. */
export function* readingOf(geometry: THREE.BufferGeometry): Reading<readonly SolidPiece[]> {
  let solids = known.get(geometry);
  if (!solids) known.set(geometry, (solids = yield* read(geometry)));
  return solids;
}
type Reading<Result> = Generator<number, Result>;
/** Corners, or cells, that are looked at before somebody else has a turn: a fifth of a millisecond at a desk. */
export const A_TURN = 3000;
/** What one look costs, in corners: at whether something is inside of something else, at a place to cut, and at a cell that is added up. */
const COSTS = { holds: 12, cut: 60, cell: 0.1 };
/** Since somebody else last had a turn. */
let looked = 0;
function isTurnOver(more: number): boolean {
  looked += more;
  return looked >= A_TURN;
}
function handsOver(): number {
  const all = looked;
  looked = 0;
  return all;
}
function* read(geometry: THREE.BufferGeometry): Reading<SolidPiece[]> {
  const { index } = geometry;
  const from = geometry.getAttribute("position");
  const all = index?.count ?? from.count;
  const pieces = piecesOf(geometry) ?? [{ stuff: undefined, corners: all, turn: new THREE.Quaternion() }];
  const corner = new THREE.Vector3();
  let first = 0;
  const cut: { points: Float32Array; turn: THREE.Quaternion; madeOf: MadeOf; longest: number }[] = [];
  for (const { stuff, corners, turn } of pieces) {
    const back = turn.clone().invert();
    const points = new Float32Array(corners * 3);
    for (let i = 0; i < corners; i++) {
      corner.fromBufferAttribute(from, index ? index.getX(first + i) : first + i).applyQuaternion(back).toArray(points, i * 3);
      if (isTurnOver(1)) yield handsOver();
    }
    first += corners;
    cut.push({ points, turn, madeOf: (stuff && SOUNDS_LIKE[stuff]) ?? "wood", longest: longestIn(points) });
  }
  const small = cut.filter(({ longest }) => longest <= (cut.length > HEAP.many ? HEAP.ofMany : HEAP.small));
  const isHeap = small.length >= HEAP.from;
  const solids: SolidPiece[] = [];
  for (const { points, turn, madeOf } of isHeap ? cut.filter((piece) => !small.includes(piece)) : cut)
    for (const { half, at, spin, isBall } of yield* solidsIn(points)) solids.push({ half, at: at.applyQuaternion(turn), turn: spin ? turn.clone().multiply(spin) : turn, madeOf, ...(isBall && { isBall }) });
  if (isHeap) solids.push(...(yield* heapOf(small)));
  return yield* withoutHidden(solids);
}
const longestIn = (points: Float32Array): number => Math.max(...new THREE.Box3().setFromArray(points).getSize(new THREE.Vector3()).toArray()) / 2;
function* heapOf(pieces: readonly { points: Float32Array; turn: THREE.Quaternion; madeOf: MadeOf }[]): Reading<SolidPiece[]> {
  const all = new Float32Array(pieces.reduce((sum, { points }) => sum + points.length, 0));
  const corner = new THREE.Vector3();
  let to = 0;
  for (const { points, turn } of pieces) for (let i = 0; i < points.length; i += 3, to += 3) {
    corner.fromArray(points, i).applyQuaternion(turn).toArray(all, to);
    if (isTurnOver(1)) yield handsOver();
  }
  const cuts = yield* cutUp(all, new THREE.Box3().setFromArray(all), HEAP.boxes);
  return cuts.map((piece): SolidPiece => ({ ...piece, turn: new THREE.Quaternion(), madeOf: pieces[0]!.madeOf }));
}
/** What is all inside of something larger: an eye in a head, a coin in the wood of a till. */
function* withoutHidden(solids: readonly SolidPiece[]): Reading<SolidPiece[]> {
  const sizeOf = ({ half }: SolidPiece) => half.x * half.y * half.z;
  const bySize = solids.toSorted((one, other) => sizeOf(other) - sizeOf(one));
  const seen: SolidPiece[] = [];
  for (const [i, one] of bySize.entries()) {
    let isHidden = false;
    for (let other = 0; other < i && !isHidden; other++) {
      isHidden = holds(bySize[other]!, one);
      if (isTurnOver(COSTS.holds)) yield handsOver();
    }
    if (!isHidden) seen.push(one);
  }
  return seen;
}
const GIVES = 0.01;
function holds({ half, at, turn, isBall }: SolidPiece, other: SolidPiece): boolean {
  const back = turn.clone().invert();
  const corner = new THREE.Vector3();
  return [-1, 1].every((x) => [-1, 1].every((y) => [-1, 1].every((z) => {
    corner.set(x, y, z).multiply(other.half).applyQuaternion(other.turn).add(other.at).sub(at).applyQuaternion(back);
    return isBall ? corner.length() <= half.x + GIVES : Math.abs(corner.x) <= half.x + GIVES && Math.abs(corner.y) <= half.y + GIVES && Math.abs(corner.z) <= half.z + GIVES;
  })));
}

interface Cut {
  half: THREE.Vector3;
  at: THREE.Vector3;
  spin?: THREE.Quaternion;
  isBall?: true;
}
/** `points` are the corners of its triangles, turned back to how it was cut. */
function* solidsIn(points: Float32Array): Reading<Cut[]> {
  const box = new THREE.Box3().setFromArray(points);
  if (box.isEmpty()) return [];
  const [half, at] = [box.getSize(new THREE.Vector3()).multiplyScalar(0.5), box.getCenter(new THREE.Vector3())];
  const longest = Math.max(...half.toArray());
  if (longest < FELT_FROM) return [];
  const { volume, area, isOpen } = yield* measure(points, at);
  const most = CUTS.find(({ upTo }) => longest <= upTo)!.boxes;
  if (isOpen) return Math.min(...half.toArray()) < CELLS.least ? [{ half, at }] : yield* cutUp(points, box, most, true);
  if (volume / (half.x * half.y * half.z * 8) >= IS_A_BOX) return [{ half, at }];
  return ballIn(points, half, at, volume) ?? roundIn(points, half, at, volume) ?? (isWire(half, volume, area) ? [] : yield* cutUp(points, box, most));
}
/** `isOpen`: its skin has a hole, so it has no volume, and what comes out of here is worth nothing. */
function* measure(points: Float32Array, middle: THREE.Vector3): Reading<{ volume: number; area: number; isOpen: boolean }> {
  const [a, b, c, faces] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let [volume, area] = [0, 0];
  for (let i = 0; i < points.length; i += 9) {
    a.fromArray(points, i).sub(middle);
    b.fromArray(points, i + 3).sub(middle);
    c.fromArray(points, i + 6).sub(middle);
    volume += triple(a, b, c) / 6;
    const face = b.sub(a).cross(c.sub(a));
    area += face.length() / 2;
    faces.addScaledVector(face, 0.5);
    if (isTurnOver(3)) yield handsOver();
  }
  // Whatever is shut faces every way alike.
  return { volume: Math.abs(volume), area, isOpen: faces.length() > area * OPEN };
}
const OPEN = 0.03;
const triple = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): number => a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x);
/** Thin, and not flat. */
function isWire(half: THREE.Vector3, volume: number, area: number): boolean {
  const thick = (2 * volume) / area;
  return volume > 0 && thick < WIRE && Math.min(...half.toArray()) > thick * 1.5;
}
/** How far the furthest corner is from the middle, or from an axis through it. */
function reachOf(points: Float32Array, at: THREE.Vector3, along?: Axis): number {
  const middle = at.toArray();
  let most = 0;
  for (let i = 0; i < points.length; i += 3) {
    let far = 0;
    for (const axis of AXES) if (axis !== along) far += (points[i + axis]! - middle[axis]!) ** 2;
    most = Math.max(most, far);
  }
  return Math.sqrt(most);
}
function ballIn(points: Float32Array, half: THREE.Vector3, at: THREE.Vector3, volume: number): Cut[] | null {
  const [least, most] = [Math.min(...half.toArray()), Math.max(...half.toArray())];
  const radius = Math.cbrt((volume * 3) / (4 * Math.PI));
  if (most > least * 1.12 || radius < least * 0.93 || reachOf(points, at) > most * 1.04) return null;
  return [{ half: new THREE.Vector3().setScalar(radius), at, isBall: true }];
}
/** Something turned on a lathe that is as wide everywhere. */
function roundIn(points: Float32Array, half: THREE.Vector3, at: THREE.Vector3, volume: number): Cut[] | null {
  const halves = half.toArray();
  for (const along of AXES) {
    const [one, other] = AXES.filter((axis) => axis !== along).map((axis) => halves[axis]!) as [number, number];
    const wide = Math.max(one, other);
    const radius = Math.sqrt(volume / (Math.PI * 2 * halves[along]!));
    if (Math.min(one, other) < wide * 0.94 || radius < wide * 0.93 || reachOf(points, at, along) > wide * 1.05) continue;
    const { boxes } = SIDES.find(({ upTo }) => wide <= upTo)!;
    // The sides are where they leave out as much of the circle as they are more than it.
    const narrow = boxes === 1 ? 1 : Math.tan(Math.PI / (2 * boxes));
    const long = radius * Math.sqrt(Math.PI / (boxes === 1 ? 4 : 2 * boxes * narrow));
    const axis = new THREE.Vector3().setComponent(along, 1);
    return Array.from({ length: boxes }, (_, i): Cut => {
      const sides = new THREE.Vector3().setScalar(long * narrow).setComponent((along + 1) % 3, long).setComponent(along, halves[along]!);
      return { half: sides, at: at.clone(), spin: new THREE.Quaternion().setFromAxisAngle(axis, (Math.PI * i) / boxes) };
    });
  }
  return null;
}

/** Which cells of a box something fills, and how many of them lie before any corner. */
class Cells {
  readonly counts: readonly [number, number, number];
  private readonly size: THREE.Vector3;
  private readonly from: THREE.Vector3;
  private readonly filled: Uint8Array;
  private sums: Int32Array = new Int32Array();

  static *of(points: Float32Array, box: THREE.Box3, isOpen: boolean): Reading<Cells> {
    const cells = new Cells(box);
    // A skin with a hole in it has no inside, so it is as thick as a cell.
    if (isOpen || !(yield* cells.fillInside(points))) for (const axis of AXES) yield* cells.fillSkin(points, axis);
    cells.sums = cells.addUp();
    if (isTurnOver(cells.filled.length * COSTS.cell)) yield handsOver();
    return cells;
  }
  private constructor(box: THREE.Box3) {
    this.from = box.min;
    const all = box.getSize(new THREE.Vector3());
    const cell = Math.max(CELLS.least, Math.max(...all.toArray()) / CELLS.many);
    this.counts = all.toArray().map((side) => clamp(Math.round(side / cell), 1, CELLS.many)) as [number, number, number];
    this.size = all.divide(new THREE.Vector3(...this.counts)).max(new THREE.Vector3().setScalar(1e-6));
    const [nx, ny, nz] = this.counts;
    this.filled = new Uint8Array(nx * ny * nz);
  }
  private *crossings(points: Float32Array, along: Axis): Reading<Map<number, { deep: number; out: number }[]>> {
    const [u, v] = AXES.filter((axis) => axis !== along) as [Axis, Axis];
    const [from, size] = [this.from.toArray(), this.size.toArray()];
    const all = new Map<number, { deep: number; out: number }[]>();
    for (let i = 0; i < points.length; i += 9) {
      if (isTurnOver(3)) yield handsOver();
      const at = (corner: number, axis: Axis) => (points[i + corner * 3 + axis]! - from[axis]!) / size[axis]!;
      const [au, av, bu, bv, cu, cv] = [at(0, u), at(0, v), at(1, u), at(1, v), at(2, u), at(2, v)];
      const area = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      if (Math.abs(area) < 1e-9) continue;
      for (let row = Math.max(0, Math.floor(Math.min(av, bv, cv) - ASIDE_V)); row < Math.min(this.counts[v], Math.ceil(Math.max(av, bv, cv))); row++)
        for (let column = Math.max(0, Math.floor(Math.min(au, bu, cu) - ASIDE_U)); column < Math.min(this.counts[u], Math.ceil(Math.max(au, bu, cu))); column++) {
          if (isTurnOver(1)) yield handsOver();
          const [x, y] = [column + ASIDE_U, row + ASIDE_V];
          const [toB, toC] = [((x - au) * (cv - av) - (y - av) * (cu - au)) / area, ((bu - au) * (y - av) - (bv - av) * (x - au)) / area];
          if (toB < 0 || toC < 0 || toB + toC > 1) continue;
          const key = row * CELLS.many + column;
          const deep = at(0, along) * (1 - toB - toC) + at(1, along) * toB + at(2, along) * toC;
          const column_ = all.get(key);
          if (column_) column_.push({ deep, out: Math.sign(area) });
          else all.set(key, [{ deep, out: Math.sign(area) }]);
        }
    }
    return all;
  }
  private fill(key: number, along: Axis, deep: number): void {
    const [u, v] = AXES.filter((axis) => axis !== along) as [Axis, Axis];
    const cell = [0, 0, 0];
    [cell[u], cell[v], cell[along]] = [key % CELLS.many, Math.floor(key / CELLS.many), clamp(deep, 0, this.counts[along] - 1)];
    this.filled[this.nth(cell[0]!, cell[1]!, cell[2]!)] = 1;
  }
  private nth(x: number, y: number, z: number): number {
    const [nx, ny] = this.counts;
    return (z * ny + y) * nx + x;
  }
  /** Whether it has an inside. */
  private *fillInside(points: Float32Array): Reading<boolean> {
    const along = AXES.reduce<Axis>((best, axis) => (this.counts[axis] < this.counts[best] ? axis : best), 0);
    const crossings = yield* this.crossings(points, along);
    let open = 0;
    for (const [key, column] of crossings) {
      column.sort((one, other) => one.deep - other.deep);
      let round = 0;
      for (const [i, { deep, out }] of column.entries()) {
        round += out;
        const next = column[i + 1];
        if (round !== 0 && next) for (let cell = Math.ceil(deep - 0.5); cell < next.deep - 0.5; cell++) this.fill(key, along, cell);
      }
      open += Number(round !== 0);
    }
    const isClosed = open < crossings.size * 0.05;
    if (!isClosed) this.filled.fill(0);
    return isClosed && crossings.size > 0;
  }
  private *fillSkin(points: Float32Array, along: Axis): Reading<void> {
    for (const [key, column] of yield* this.crossings(points, along)) for (const { deep } of column) this.fill(key, along, Math.floor(deep));
  }
  private addUp(): Int32Array {
    const [nx, ny, nz] = this.counts;
    const sums = new Int32Array((nx + 1) * (ny + 1) * (nz + 1));
    const at = (x: number, y: number, z: number) => (z * (ny + 1) + y) * (nx + 1) + x;
    for (let z = 1; z <= nz; z++) for (let y = 1; y <= ny; y++) for (let x = 1, row = 0; x <= nx; x++) {
      row += this.filled[this.nth(x - 1, y - 1, z - 1)]!;
      sums[at(x, y, z)] = row + sums[at(x, y - 1, z)]! + sums[at(x, y, z - 1)]! - sums[at(x, y - 1, z - 1)]!;
    }
    return sums;
  }
  /** How many are filled from one corner up to another. */
  private count(from: Readonly<Corner>, to: Readonly<Corner>): number {
    const { sums, counts } = this;
    const row = counts[0] + 1;
    const layer = row * (counts[1] + 1);
    const [low, high] = [from[2] * layer, to[2] * layer];
    const [near, far] = [from[1] * row, to[1] * row];
    const inLayer = (x: number) => sums[high + far + x]! - sums[high + near + x]! - sums[low + far + x]! + sums[low + near + x]!;
    return inLayer(to[0]) - inLayer(from[0]);
  }
  /** Without the empty rows round it. Null if all of it is empty. */
  tight(from: Corner, to: Corner): Region | null {
    const filled = this.count(from, to);
    if (filled === 0) return null;
    const [low, high]: [Corner, Corner] = [[from[0], from[1], from[2]], [to[0], to[1], to[2]]];
    for (const axis of AXES) {
      let [first, last] = [low[axis], high[axis] - 1];
      const isEmpty = (at: number) => {
        [low[axis], high[axis]] = [at, at + 1];
        return this.count(low, high) === 0;
      };
      while (isEmpty(first)) first++;
      while (isEmpty(last)) last--;
      [low[axis], high[axis]] = [first, last + 1];
    }
    return { from: low, to: high, filled, air: (high[0] - low[0]) * (high[1] - low[1]) * (high[2] - low[2]) - filled };
  }
  private cutAt({ from, to }: Region, axis: Axis, at: number): Region[] {
    return [this.tight(from, withPlace(to, axis, at)), this.tight(withPlace(from, axis, at), to)].filter((part) => part !== null);
  }
  /** Cut in two where it leaves the least air. */
  private *bestCut(region: Region): Reading<Region[]> {
    let best = [region];
    for (const axis of AXES) for (let at = region.from[axis] + 1; at < region.to[axis]; at++) {
      const parts = this.cutAt(region, axis, at);
      if (airIn(parts) < airIn(best)) best = parts;
      if (isTurnOver(COSTS.cut)) yield handsOver();
    }
    return best;
  }
  /** Something hollow keeps its air wherever it is cut once, so it is halved in the way that lets the next cuts take the most. */
  *halves(region: Region): Reading<Region[]> {
    const best = yield* this.bestCut(region);
    if (airIn(best) < region.air * GAINS) return best;
    const { from, to } = region;
    const inHalf = AXES.filter((axis) => to[axis] - from[axis] > 1).map((axis) => this.cutAt(region, axis, Math.floor((from[axis] + to[axis]) / 2)));
    const left: number[] = [];
    for (const parts of inHalf) {
      let air = 0;
      for (const part of parts) air += airIn(yield* this.bestCut(part));
      left.push(air);
    }
    return inHalf[left.indexOf(Math.min(...left))] ?? best;
  }
  boxOf({ from, to }: Region): Cut {
    const [low, high] = [from, to].map((corner) => new THREE.Vector3(...corner).multiply(this.size).add(this.from)) as [THREE.Vector3, THREE.Vector3];
    return { half: high.clone().sub(low).multiplyScalar(0.5), at: low.add(high).multiplyScalar(0.5) };
  }
}
/** Where in a cell a ray goes through it: not in the middle, where the edges of what people make are. */
const [ASIDE_U, ASIDE_V] = [0.4931, 0.5077];
type Corner = [number, number, number];
interface Region {
  from: Corner;
  to: Corner;
  filled: number;
  air: number;
}
const airIn = (regions: readonly Region[]): number => regions.reduce((sum, { air }) => sum + air, 0);
/** The share of its air that something keeps at most if it is worth cutting there. */
const GAINS = 0.85;
function withPlace(corner: Corner, axis: Axis, at: number): Corner {
  const other: Corner = [corner[0], corner[1], corner[2]];
  other[axis] = at;
  return other;
}
/** Cuts what has the most air in it in two, until there is little left, or there are enough of them. */
function* cutUp(points: Float32Array, box: THREE.Box3, most: number, isOpen = false): Reading<Cut[]> {
  const cells = yield* Cells.of(points, box, isOpen);
  const whole = cells.tight([0, 0, 0], [...cells.counts]);
  if (!whole) return [];
  let regions = [whole];
  const enough = most * (most < HEAP.boxes && whole.filled < (whole.filled + whole.air) * HOLLOW.below ? HOLLOW.times : 1);
  while (regions.length < enough && airIn(regions) > whole.filled * AIR) {
    const airy = regions.reduce((one, other) => (other.air > one.air ? other : one));
    const parts = yield* cells.halves(airy);
    if (parts.length < 2) break;
    regions = [...regions.filter((region) => region !== airy), ...parts];
  }
  const share = Math.cbrt(whole.filled / regions.reduce((sum, { air, filled }) => sum + air + filled, 0));
  return regions.map((region) => {
    const { half, at } = cells.boxOf(region);
    return { half: new THREE.Vector3(...half.toArray().map((side) => Math.max(side * share, side - GOES_IN))), at };
  });
}
