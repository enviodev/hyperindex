import * as THREE from "three";
import { clamp, lerp, Random, smoothstep } from "../engine/math.ts";
import { type Cell, CELLS, PICTURE_SIZE } from "./forest-pictures.ts";

/** Triangles of one kind: what light comes through, or what it doesn't. In line space. */
export interface Growth {
  positions: number[];
  normals: number[];
  uvs: number[];
  /** How far it goes with the wind, when, how open to the sky it is, and how light its leaves are or how mossy its bark is. 0 to 1. */
  traits: number[];
  indices: number[];
}
export interface Planted {
  leaves: Growth;
  solids: Growth;
}
export const nothing = (): Planted => ({ leaves: emptyGrowth(), solids: emptyGrowth() });
const emptyGrowth = (): Growth => ({ positions: [], normals: [], uvs: [], traits: [], indices: [] });
export const trianglesOf = ({ leaves, solids }: Planted): number => (leaves.indices.length + solids.indices.length) / 3;

/** What was scanned in one piece, standing on its middle. */
export type Thing = "stone" | "otherStone" | "log";
export type Things = Record<Thing, THREE.BufferGeometry>;

/** A place around a hole: along the wall from the middle of the hole, up from the floor, and out from the wall. */
export type Spot = readonly [along: number, up: number, out: number];
interface Traits {
  sway?: number;
  phase?: number;
  open?: number;
  tint?: number;
}

const { leaves: LEAVES, solids: SOLIDS } = CELLS;
/** Solid things don't swing, so what says when they would has room for this: a sheet of leaves without end, whose place in its picture is counted in pictures, and which keeps the sun off nothing. */
export const ENDLESS = 1;
/** From 0 to 1 across a cell to a place in the picture. Its top is at 0. */
const inCell = ([left, top, width, height]: Cell, across: number, down: number): [number, number] => [(left + across * width) / PICTURE_SIZE, (top + down * height) / PICTURE_SIZE];

const [a, b, c, side, up] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const UP = new THREE.Vector3(0, 1, 0);
const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Grows things around one hole. All of them are given where they are around it, and end up in line space. */
export class Grower {
  readonly planted = nothing();
  readonly random: Random;
  /** From around the hole to line space. */
  private readonly toLine: (spot: Spot, into: THREE.Vector3) => THREE.Vector3;
  constructor(random: Random, toLine: (spot: Spot, into: THREE.Vector3) => THREE.Vector3) {
    this.random = random;
    this.toLine = toLine;
  }

  /** A sheet of points, `columns` by `rows`, with its normals worked out from its own shape unless `facing` has them. */
  private sheet(kind: keyof Planted, columns: number, rows: number, at: (column: number, row: number) => { spot: THREE.Vector3; uv: readonly [number, number]; traits: Traits }, facing?: (spot: THREE.Vector3, own: THREE.Vector3) => THREE.Vector3): void {
    const growth = this.planted[kind];
    const first = growth.positions.length / 3;
    const points: THREE.Vector3[] = [];
    for (let row = 0; row <= rows; row++) for (let column = 0; column <= columns; column++) {
      const { spot, uv, traits } = at(column, row);
      points.push(spot.clone());
      growth.uvs.push(...uv);
      growth.traits.push(traits.sway ?? 0, traits.phase ?? 0, traits.open ?? 1, traits.tint ?? 0.5);
      growth.positions.push(...this.toLine([spot.x, spot.y, spot.z], a).toArray());
    }
    const wide = columns + 1;
    const origin = this.toLine([0, 0, 0], new THREE.Vector3());
    for (let row = 0; row <= rows; row++) for (let column = 0; column <= columns; column++) {
      const [left, right] = [points[row * wide + Math.max(0, column - 1)]!, points[row * wide + Math.min(columns, column + 1)]!];
      const [below, above] = [points[Math.max(0, row - 1) * wide + column]!, points[Math.min(rows, row + 1) * wide + column]!];
      const own = b.subVectors(right, left).cross(c.subVectors(above, below)).normalize();
      const normal = facing ? facing(points[row * wide + column]!, own.clone()) : own;
      growth.normals.push(...this.toLine([normal.x, normal.y, normal.z], a).sub(origin).normalize().toArray());
      if (row < rows && column < columns) {
        const corner = first + row * wide + column;
        growth.indices.push(corner, corner + 1, corner + wide, corner + 1, corner + wide + 1, corner + wide);
      }
    }
  }

  /** A trunk with its roots in the ground. `lean` is how far its top is from above its foot, in metres a metre. */
  trunk([along, ground, out]: Spot, radius: number, height: number, lean: readonly [number, number]): void {
    const { random } = this;
    const roots = Array.from({ length: 5 }, (_, i) => ({ at: (i / 5) * Math.PI * 2 + random.range(-0.4, 0.4), size: random.range(0.4, 1.25) }));
    const [turn, bend, wave, moss] = [random.range(0, 6.28), random.range(-0.12, 0.12), random.range(0, 6.28), random.range(0.45, 0.9)];
    const HEIGHTS = [-1, 0, 0.1, 0.24, 0.45, 0.8, 1.5, 2.6, 4, 6].filter((level, i) => i < 4 || level < height * 1.4);
    const SIDES = 14;
    this.sheet("solids", SIDES, HEIGHTS.length - 1, (column, row) => {
      const level = HEIGHTS[row]!, angle = (column / SIDES) * Math.PI * 2;
      const root = roots.reduce((sum, { at, size }) => sum + size * Math.max(0, Math.cos(Math.min(Math.PI / 2, Math.abs(Math.atan2(Math.sin(angle - at), Math.cos(angle - at))) * 2.1))) ** 1.5, 0);
      const flare = Math.exp(-Math.max(0, level) / 0.26) * (0.3 + 1.5 * root);
      const bark = 1 + 0.07 * Math.sin(angle * 3 + wave) + 0.04 * Math.sin(angle * 5 - wave + level * 1.4);
      const thick = radius * (bark * (1 - 0.055 * Math.max(0, level)) + flare * (level < 0 ? 1.25 : 1));
      const [awayX, awayZ] = [lean[0] * level + bend * Math.sin(level * 0.9), lean[1] * level];
      const spot = v3(along + awayX + Math.cos(angle + turn) * thick, ground + level, out + awayZ - Math.sin(angle + turn) * thick);
      const [u, v] = inCell(SOLIDS.bark, 0.006 + 0.988 * (column / SIDES), 1 - level / (Math.PI * 2 * radius));
      return { spot, uv: [u, v], traits: { open: lerp(0.3, 1, smoothstep(-0.05, 0.7, level)), tint: moss * smoothstep(1.7, 0, level) } };
    });
  }

  /** Something that was scanned, put down. */
  thing(shape: THREE.BufferGeometry, cell: Cell, spot: Spot, size: number, turn: THREE.Euler, moss: number): void {
    const growth = this.planted.solids;
    const first = growth.positions.length / 3;
    const [position, normal, uv] = ["position", "normal", "uv"].map((name) => shape.getAttribute(name)) as [THREE.BufferAttribute, THREE.BufferAttribute, THREE.BufferAttribute];
    const origin = this.toLine([0, 0, 0], new THREE.Vector3());
    for (let i = 0; i < position.count; i++) {
      a.fromBufferAttribute(position, i).multiplyScalar(size).applyEuler(turn);
      const level = a.y / size;
      growth.positions.push(...this.toLine([spot[0] + a.x, spot[1] + a.y, spot[2] + a.z], b).toArray());
      a.fromBufferAttribute(normal, i).applyEuler(turn);
      const facesUp = a.y;
      growth.normals.push(...this.toLine([a.x, a.y, a.z], b).sub(origin).normalize().toArray());
      growth.uvs.push(...inCell(cell, uv.getX(i), uv.getY(i)));
      growth.traits.push(0, 0, 0.45 + 0.55 * smoothstep(-0.3, 0.5, level + facesUp * 0.3), moss * smoothstep(-0.2, 0.7, facesUp));
    }
    // What stands in a mirror has its triangles the other way round, and is drawn from both sides.
    for (let i = 0; i < shape.index!.count; i++) growth.indices.push(first + shape.index!.getX(i));
  }

  /** The ground, from the wall out, `half` a hole and `more` to both sides. `height` says how high it is. */
  bank(half: number, more: number, out: number, height: (along: number, out: number) => number): void {
    const [columns, rows] = [9, 6];
    const reach = half + more;
    const shift = this.random.next();
    this.sheet("solids", columns, rows, (column, row) => {
      const along = lerp(-reach, reach, column / columns);
      // Some walls are round. Beside the hole nobody sees where it begins, and who looks down behind the sill sees its steep side.
      const begin = Math.abs(along) > half + 0.4 ? 0.75 : 0.36, away = lerp(begin, out, (Math.max(0, row - 1) / (rows - 1)) ** 1.3);
      const uv = inCell(SOLIDS.ground, 0.02 + 0.96 * (column % 2), 0.02 + 0.96 * Math.abs(((row * 0.55 + shift) % 2) - 1));
      return { spot: v3(along, height(along, away) - (row === 0 ? 1.2 : 0), away), uv, traits: { open: lerp(0.75, 0.3, row / rows), tint: 0.25 } };
    });
  }

  /** The dark of the wood, which keeps the sun off nothing and glows where the light comes through: leaves behind leaves, along a path around the hole. */
  dark(path: readonly (readonly [along: number, out: number, height: number])[], ground: (along: number, out: number) => number, glow: (along: number, high: number, out: number) => number): void {
    const { random } = this;
    const [rows, shift] = [4, random.next()];
    let walked = 0;
    const across = path.map(([along, out], i) => (walked += i === 0 ? shift : Math.hypot(along - path[i - 1]![0], out - path[i - 1]![1]) / 1.7));
    const tops = path.map(([, , height]) => height * random.range(0.9, 1.1));
    this.sheet("solids", path.length - 1, rows, (column, row) => {
      const [along, out] = path[column]!;
      const level = tops[column]! * (row / rows);
      const spot = v3(along, ground(along, out) - 0.1 + level, out - 0.2 * (row % 2));
      return { spot, uv: [across[column]!, level / 0.85], traits: { phase: ENDLESS, open: 0.34 + 0.16 * (row / rows), tint: glow(spot.x, spot.y, spot.z) } };
    });
  }

  /** A branch full of leaves, seen from a few steps away. It bends, cups and hangs, turned to who looks out or up, and it is lit as a part of the round bush around `heart`. */
  branch(from: THREE.Vector3, toward: THREE.Vector3, length: number, heart: THREE.Vector3, { sway = 0.6, open = 1 }: Traits = {}, isOverhead = false): void {
    const { random } = this;
    const along = toward.clone().normalize();
    side.crossVectors(along, isOverhead ? v3(random.range(-0.3, 0.3), 1, 0.2) : v3(random.range(-0.3, 0.3), 0.2, 1)).normalize();
    side.applyAxisAngle(along, random.range(-0.6, 0.6));
    const across = side.clone();
    const facing = up.crossVectors(across, along).clone();
    const cell = random.chance(0.5) ? LEAVES.branch : LEAVES.otherBranch;
    const [mirrored, phase, tint, hang, cup] = [random.chance(0.5), random.next(), random.range(0.2, 0.9), random.range(0.12, 0.3), random.range(0.12, 0.34)];
    const [columns, rows] = [2, 3];
    this.sheet("leaves", columns, rows, (column, row) => {
      const [s, t] = [column / columns - 0.5, row / rows];
      const spot = from.clone().addScaledVector(along, t * length).addScaledVector(across, s * length).addScaledVector(facing, (0.25 - s * s * 4 * 0.5) * cup * length);
      spot.y -= hang * t * t * length;
      // Whole branches stay behind the wall.
      spot.z = Math.max(spot.z, BEHIND_WALL + 0.1 * t);
      return { spot, uv: inCell(cell, mirrored ? 0.5 - s : 0.5 + s, 1 - t), traits: { sway: sway * (0.25 + 0.75 * t), phase, open: open * lerp(0.35, 1, t), tint } };
    }, (spot, own) => own.multiplyScalar(own.dot(a.subVectors(spot, heart)) < 0 ? -0.5 : 0.5).add(a.subVectors(spot, heart).normalize()).normalize());
  }

  /** One long leaf that arches over, folded along its middle. */
  private ribbon(cell: Cell, foot: THREE.Vector3, turn: number, length: number, width: number, from: number, to: number, segments: number, fold: number, traits: Required<Traits>): void {
    const spine = foot.clone();
    const way = v3(Math.cos(turn), 0, Math.sin(turn)), across = v3(-Math.sin(turn), 0, Math.cos(turn));
    const spines = [spine.clone()];
    for (let i = 0; i < segments; i++) {
      const slope = lerp(from, to, (i + 0.5) / segments);
      spine.addScaledVector(way, (Math.cos(slope) * length) / segments);
      spine.y += (Math.sin(slope) * length) / segments;
      spines.push(spine.clone());
    }
    const columns = fold === 0 ? 1 : 2;
    this.sheet("leaves", columns, segments, (column, row) => {
      const [s, t] = [column / columns - 0.5, row / segments];
      const spot = spines[row]!.clone().addScaledVector(across, s * width);
      spot.y += Math.abs(s) * width * fold;
      return { spot, uv: inCell(cell, 0.5 + s, 1 - t), traits: { ...traits, sway: traits.sway * t * t, open: traits.open * lerp(0.3, 1, t) } };
    });
  }
  fern([along, ground, out]: Spot, size: number): void {
    const { random } = this;
    const count = random.int(9, 11), start = random.range(0, 6.28);
    for (let i = 0; i < count; i++) {
      const cell = random.pick(LEAVES.fronds), length = size * random.range(0.72, 1.1), young = i % 4 === 3;
      this.ribbon(cell, v3(along + random.range(-0.03, 0.03), ground - 0.02, out + random.range(-0.03, 0.03)), start + (i / count) * 6.28 + random.range(-0.25, 0.25), length * (young ? 0.75 : 1), length * 0.26, young ? 1.5 : random.range(1, 1.3), young ? 0.5 : random.range(-0.75, -0.2), 6, 0.35, { sway: 0.45, phase: random.next(), open: 1, tint: random.range(0.35, 0.8) });
    }
  }
  broadLeaves([along, ground, out]: Spot, size: number): void {
    const { random } = this;
    const count = random.int(6, 8), start = random.range(0, 6.28);
    for (let i = 0; i < count; i++) {
      const length = size * random.range(0.65, 1.15);
      this.ribbon(random.pick(LEAVES.broad), v3(along, ground - 0.02, out), start + i * 2.4 + random.range(-0.3, 0.3), length, length * 0.46, random.range(0.85, 1.35), random.range(-0.6, 0), 4, 0.42, { sway: 0.25, phase: random.next(), open: 1, tint: random.range(0.35, 0.75) });
    }
  }
  grass([along, ground, out]: Spot, size: number, count: number): void {
    const { random } = this;
    for (let i = 0; i < count; i++) {
      const [turn, away] = [random.range(0, 6.28), Math.sqrt(random.next()) * 0.2];
      const length = size * random.range(0.5, 1.15);
      this.ribbon(LEAVES.blades[random.chance(0.12) ? 2 : random.pick([0, 1, 3])]!, v3(along + Math.cos(turn) * away * 1.8, ground - 0.03, out + Math.sin(turn) * away), turn + random.range(-0.6, 0.6), length, 0.03, random.range(1.25, 1.55), random.range(-0.4, 1), 3, 0, { sway: 0.8, phase: random.next(), open: 1, tint: random.range(0.3, 0.9) });
    }
  }

  /** A leaf on its stalk, folded a little along its middle. */
  private leaf(cell: Cell, stalk: THREE.Vector3, toward: THREE.Vector3, faces: THREE.Vector3, length: number, width: number, traits: Traits, fold = 0.22): void {
    const along = toward.clone().normalize(), across = new THREE.Vector3().crossVectors(along, faces).normalize();
    const out = new THREE.Vector3().crossVectors(across, along);
    this.sheet("leaves", 2, 2, (column, row) => {
      const [s, t] = [column / 2 - 0.5, row / 2];
      const spot = stalk.clone().addScaledVector(along, t * length).addScaledVector(across, s * width).addScaledVector(out, (Math.abs(s) * 2 * fold - t * t * 0.18) * width);
      return { spot, uv: inCell(cell, 0.5 + s, 1 - t), traits };
    });
  }
  /** Wood no thicker than a finger. */
  private stem(path: readonly THREE.Vector3[], thick: number, sway: (t: number) => number, phase: number): void {
    const SIDES = 3;
    this.sheet("solids", SIDES, path.length - 1, (column, row) => {
      const [t, angle] = [row / (path.length - 1), (column / SIDES) * Math.PI * 2];
      const way = c.subVectors(path[Math.min(path.length - 1, row + 1)]!, path[Math.max(0, row - 1)]!).normalize();
      const [first, second] = [side.crossVectors(way, Math.abs(way.y) > 0.9 ? v3(1, 0, 0) : UP).normalize(), up.crossVectors(way, side)];
      const spot = path[row]!.clone().addScaledVector(first, Math.cos(angle) * thick * (1 - 0.7 * t)).addScaledVector(second, Math.sin(angle) * thick * (1 - 0.7 * t));
      return { spot, uv: inCell(SOLIDS.bark, 0.1 + column * 0.02, t), traits: { sway: sway(t), phase, open: 1, tint: 0.1 } };
    });
  }
  /** A twig that comes in from `from` and has leaves on both sides. */
  twig(from: THREE.Vector3, to: THREE.Vector3, leaves: number): void {
    const { random } = this;
    const phase = random.next();
    const length = from.distanceTo(to), hang = random.range(0.06, 0.14) * length;
    const place = (t: number) => from.clone().lerp(to, t).add(v3(Math.sin(t * 5) * 0.03, Math.sin(t * Math.PI) * hang, 0));
    this.stem([0, 0.25, 0.5, 0.75, 1].map(place), 0.011, (t) => 0.5 * t, phase);
    for (let i = 0; i <= leaves; i++) {
      const t = 0.18 + (0.82 * i) / leaves, spot = place(t);
      const way = place(Math.min(1, t + 0.05)).sub(place(t - 0.05)).normalize();
      const across = new THREE.Vector3().crossVectors(way, UP).normalize().multiplyScalar(i === leaves ? 0 : i % 2 ? 1.1 : -1.1);
      const size = random.range(0.085, 0.13) * lerp(1.1, 0.8, t);
      this.leaf(random.pick(LEAVES.beech), spot, way.add(across).add(v3(random.range(-0.2, 0.2), random.range(-0.5, 0.05), random.range(-0.2, 0.2))), v3(random.range(-0.3, 0.3), 1, random.range(-0.3, 0.3)), size, size * 0.72, { sway: 0.5 * t + 0.08, phase, open: 1, tint: random.range(0.4, 0.8) });
    }
  }
  /** Ivy along a path. `faces` is where the wall it hangs on isn't. */
  ivy(path: readonly THREE.Vector3[], faces: (t: number) => THREE.Vector3, leaves: number): void {
    const { random } = this;
    const curve = new THREE.CatmullRomCurve3([...path]);
    this.stem(Array.from({ length: 7 }, (_, i) => curve.getPoint(i / 6)), 0.007, () => 0, 0);
    for (let i = 0; i < leaves; i++) {
      const t = (i + random.range(0.1, 0.9)) / leaves, spot = curve.getPoint(t), out = faces(t);
      const size = random.range(0.075, 0.15) * lerp(1.1, 0.65, t);
      const aside = new THREE.Vector3().crossVectors(curve.getTangent(t), out).normalize().multiplyScalar((i % 2 ? 1 : -1) * random.range(0.4, 1.2));
      const hangs = v3(random.range(-0.2, 0.2), -0.8, 0).add(aside).addScaledVector(out, 0.35);
      this.leaf(random.pick(LEAVES.ivy), spot.addScaledVector(out, random.range(0.005, 0.035)), hangs, out.clone().add(v3(random.range(-0.35, 0.35), random.range(0, 0.6), random.range(-0.35, 0.35))), size, size, { sway: 0.05, phase: random.next(), open: lerp(1, 0.75, t), tint: random.range(0.3, 0.75) }, 0.12);
    }
  }
  /** Leaves of last autumn, curled up, lying flat. */
  dryLeaves(spots: readonly Spot[]): void {
    const { random } = this;
    for (const [along, ground, out] of spots) {
      const turn = random.range(0, 6.28), size = random.range(0.09, 0.15);
      this.leaf(random.pick(LEAVES.dry), v3(along, ground + 0.012, out), v3(Math.cos(turn), 0.16, Math.sin(turn)), UP, size * 0.75, size, { open: 0.9, tint: random.range(0.3, 0.8) }, random.range(0.15, 0.4));
    }
  }
}

/** The part of a hole that planting has to know. `side` is as in daylight.ts. */
export interface Hole {
  side: -1 | 0 | 1 | "ahead";
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
}
export interface Site {
  /** Every hole in this wall, this one too. Nothing is put in front of the others, and all of them look out on the same ground. */
  neighbours: readonly Hole[];
  /** Where the light goes, in line space, or null where the sun doesn't come in. */
  sunWay: THREE.Vector3 | null;
  /** Its place in the row of holes of its wall. Two in a row never get the same. */
  number: number;
  seed: string;
  things: Things;
  /** How far down ivy may hang inside and whether leaves may lie on the floor: false where a shelf or somebody stands. */
  inside?: { ivy: number; floor: boolean };
}
/** What stands around a hole, and what is only worth it from close by. */
export interface Garden {
  always: Planted;
  near: Planted;
}

/** Where a hole's own places are in line space. */
export function spotToLine({ side: wall, x, y: _, z }: Hole): (spot: Spot, into: THREE.Vector3) => THREE.Vector3 {
  if (wall === "ahead") return ([along, high, out], into) => into.set(x + along, high, z - out);
  if (wall === 0) return ([along, high, out], into) => into.set(x + out, high, z - along);
  return ([along, high, out], into) => into.set(x + wall * out, high, z - along);
}
/** How far something is along the wall from a hole. It is the same way round for all holes of a wall. */
const alongFrom = (hole: Hole, other: Hole) => (hole.side === "ahead" ? other.x - hole.x : hole.z - other.z);
const mostOut = 3.9;
/** Metres from the face of a wall to where its blocks end. */
const BEHIND_WALL = 0.38;

/** The ground outside of a wall: just under the sill of each hole, as if earth had been piled up against it, and rising from there to hide where it ends. */
export function groundOutside(hole: Hole, neighbours: readonly Hole[]): (along: number, out: number) => number {
  const sills = [hole, ...neighbours.filter((other) => other !== hole)].map((other) => ({ at: alongFrom(hole, other), half: other.width / 2, sill: clamp(other.y - other.height / 2 - 0.12, -0.12, 2.4) }));
  return (along, out) => {
    const low = Math.min(...sills.map(({ at, half, sill }) => sill + 1.15 * Math.max(0, Math.abs(along - at) - half - 0.15)), sills[0]!.sill + 0.9);
    const lumps = 0.06 * Math.sin(along * 2.3 + hole.z) + 0.05 * Math.sin(along * 1.1 - out * 2.9 + hole.z * 0.7);
    return low + lumps * smoothstep(0.1, 0.8, out) + 0.5 * smoothstep(0.5, mostOut, out);
  };
}

/** What stands in the first row, in the middle, right behind the sill and in the hole itself. Each list goes round at its own pace. */
const MIDDLES = ["log", "stone", "trunk", "otherStone"] as const;
const LOWS = ["fern", "grass", "broad", "fernAndGrass", "broadAndGrass"] as const;
const REACHES = ["twig", "ivy", "nothing", "frond", "ivy", "twig", "nothing"] as const;

/** Plants the edge of a wood around a hole, so that whoever looks out from anywhere sees leaves, bark or earth within a few steps. */
export function plantAround(hole: Hole, site: Site): Garden {
  const { neighbours, sunWay, number, seed, things, inside = { ivy: 0.7, floor: true } } = site;
  const random = new Random(seed);
  const spot = spotToLine(hole);
  // What comes in lies on the floor, not in it.
  const toLine = ([along, high, out]: Spot, into: THREE.Vector3) => spot([along, out < 0.1 ? Math.max(high, 0.01) : high, out], into);
  const [far, close] = [new Grower(random, toLine), new Grower(random, toLine)];
  if (hole.side === 0) {
    plantAbove(hole, far, sunWay);
    return { always: far.planted, near: close.planted };
  }
  const { width, height, y } = hole;
  const [half, sill, top] = [width / 2, y - height / 2, y + height / 2];
  const ground = groundOutside(hole, neighbours);
  const toSun = sunWay ? sunSlope(hole, sunWay) : null;
  const sunny = toSun ? Math.sign(toSun[0]) || 1 : random.pick([-1, 1]);
  /** Metres to the light on its way to one of the holes, less than nothing inside of it. */
  const fromBeam = (along: number, high: number, out: number) => (toSun ? Math.min(...neighbours.map((other) => Math.max(Math.abs(along - alongFrom(hole, other) - toSun[0] * out) - other.width / 2, Math.abs(high - other.y - toSun[1] * out) - other.height / 2))) : Infinity);
  /** Whether something so close to the wall would be in front of another hole. */
  const inTheWay = (along: number, reach: number) => neighbours.some((other) => other !== hole && Math.abs(along - alongFrom(hole, other)) < other.width / 2 + reach);
  const open = clamp(width * height, 0.25, 2);

  /** A branch, unless it would hang in the light. */
  const branch = (from: THREE.Vector3, way: THREE.Vector3, length: number, heart: THREE.Vector3, traits: Traits) => {
    const step = way.clone().normalize().multiplyScalar(length);
    if ([0.3, 0.6, 0.9].some((t) => fromBeam(from.x + step.x * t, from.y + step.y * t, from.z + step.z * t) < length * 0.28)) return;
    far.branch(from, way, length, heart, traits);
  };

  far.bank(half, 3.4, mostOut, ground);
  const arm = half + 2.6;
  // Higher than anybody can look. Of another hole it is the background, too, so it keeps away from that.
  const edge = ([along, out]: readonly [number, number]) => [along, inTheWay(along, 0.9) ? Math.max(out, 3.3) : out, top - sill + 0.9 + out * 0.5] as const;
  far.dark(([[-arm - 0.5, 0.45], [-arm - 0.1, 1.6], [-arm * 0.72, 2.9], [-arm * 0.42, 3.3], [-arm * 0.15, 3.45], [arm * 0.15, 3.45], [arm * 0.42, 3.3], [arm * 0.72, 2.9], [arm + 0.1, 1.6], [arm + 0.5, 0.45]] as const).map(edge), ground, (along, high, out) => smoothstep(1, 0.1, fromBeam(along, high, out)));

  // The first trunk is cut by the frame, away from the sun. The next ones stand where the first leaves a gap to somebody who rolls by.
  const firstAt = -sunny * (half * random.range(0.62, 0.95) + 0.12), firstOut = random.range(1, 1.45), firstThick = random.range(0.17, 0.27) * (0.75 + 0.25 * open);
  const leanOf = () => [random.range(-0.07, 0.07), random.range(-0.03, 0.09)] as const;
  const trunkAt = (along: number, out: number, thick: number) => {
    if (inTheWay(along, thick + 0.1) && out < 1.6) return;
    if (toSun) {
      const [center, bite] = [toSun[0] * out, Math.min(0.15, half * 0.2)];
      const isInLight = () => fromBeam(along, y + toSun[1] * out, out) < thick - bite - 0.01;
      if (isInLight()) along = center + (along < center ? -1 : 1) * (half - bite + thick);
      if (isInLight()) return;
    }
    far.trunk([along, ground(along, out) - 0.04, out], thick, 6, leanOf());
  };
  trunkAt(firstAt, firstOut, firstThick);
  trunkAt(sunny * (half + random.range(0.75, 1.15)), random.range(1.9, 2.5), random.range(0.13, 0.2));
  if (MIDDLES[number % MIDDLES.length] === "trunk") trunkAt(-sunny * (half * 0.2 + random.range(0.1, 0.4)), random.range(2.7, 3.2), random.range(0.2, 0.3));

  // Bushes: at both ends, for who looks out sideways, and in front of the dark.
  const bush = (along: number, out: number, tall: number, count: number, aside = 0) => {
    const foot = v3(along, ground(along, out) - 0.05, out), heart = foot.clone().add(v3(0, tall * 0.3, 0.35));
    const start = random.range(0, 6.28);
    for (let i = 0; i < count; i++) {
      const angle = start + i * 2.4, wide = random.range(0.25, 0.85);
      const way = v3(Math.cos(angle) * wide + aside, random.range(0.55, 1.2), Math.sin(angle) * wide - 0.12);
      const from = foot.clone().add(v3(Math.cos(angle) * 0.14, (0.05 + (0.5 * i) / count) * tall, Math.sin(angle) * 0.14));
      branch(from, way, Math.min(1.15, tall * random.range(0.62, 0.95)), heart, { open: 0.85 });
    }
  };
  const tall = Math.max(1, top - sill + 0.55);
  for (const end of [-1, 1]) {
    for (const [away, out, high, count] of [[0.75, 0.75, 0.85, 4], [1.55, 1.3, 1.05, 4], [2.3, 2.1, 1.1, 4]] as const) {
      const along = end * (half + away) + random.range(-0.12, 0.12);
      if (!inTheWay(along, out < 1.5 ? 0.5 : 0)) bush(along, out + random.range(-0.1, 0.1), tall * high, count, end * 0.35);
    }
  }
  for (const place of [-0.75, -0.1, 0.6]) bush(place * (half + 0.9) + random.range(-0.2, 0.2), random.range(2.7, 3.2), tall * random.range(0.8, 1.05), 5);

  // From above: hanging branches close the top of the view, and leave a clearing for the sun.
  for (let i = 0; i < 9; i++) {
    const out = lerp(1.1, 3.4, i / 8), along = lerp(-half - 1.2, half + 1.2, ((i * 5) % 9) / 8) + random.range(-0.2, 0.2);
    const from = v3(along, top + 0.75 + out * 0.42 + random.range(0, 0.3), out + 0.15);
    branch(from, v3(random.range(-0.5, 0.5), -1, random.range(-0.4, 0.15)), random.range(0.85, 1.25), from.clone().add(v3(0, 0.4, 0.6)), { sway: 0.8 });
  }
  // Two that the light has to pass: their shadows are what falls into the room. The middle of it stays free.
  if (toSun) for (const edge of [-1, 1]) {
    const out = random.range(1.5, 2.3), length = clamp(height * 0.6, 0.35, 0.8);
    const along = toSun[0] * out + edge * (half + length * 0.12), high = y + toSun[1] * out + height * 0.5;
    far.branch(v3(along + edge * 0.15, high + length * 0.3, out), v3(-edge * 0.25, -1, 0), length, v3(along, high + 0.6, out + 0.5), { sway: 0.9 });
  }

  const middle = MIDDLES[number % MIDDLES.length]!;
  const middleAt = random.range(-0.35, 0.35) * half + sunny * half * 0.25, middleOut = random.range(1.25, 1.7);
  const under = ground(middleAt, middleOut);
  if (middle === "log") close.thing(things.log, SOLIDS.log, [middleAt, under + 0.05, middleOut], random.range(0.85, 1.05), new THREE.Euler(random.range(-0.4, 0.4), random.range(-0.35, 0.35), random.range(-0.05, 0.05)), 0.55);
  else if (middle !== "trunk") close.thing(things[middle], SOLIDS.stones, [middleAt, under + 0.02, middleOut], random.range(0.2, 0.3), new THREE.Euler(random.range(-0.2, 0.2), random.range(0, 6.28), random.range(-0.15, 0.15)), random.range(0.3, 0.8));

  const low = LOWS[number % LOWS.length]!;
  const lowAt = sunny * half * random.range(0.2, 0.7), lowOut = random.range(0.55, 0.85), size = clamp(height * 0.62, 0.32, 0.72);
  if (low.startsWith("fern")) close.fern([lowAt, ground(lowAt, lowOut), lowOut], size);
  if (low.startsWith("broad")) close.broadLeaves([lowAt, ground(lowAt, lowOut), lowOut], size * 0.8);
  const grassAt = low === "grass" ? lowAt : -lowAt * 1.2;
  if (low.toLowerCase().includes("grass")) close.grass([grassAt, ground(grassAt, lowOut), lowOut], size * 1.05, 30);
  close.dryLeaves(Array.from({ length: 5 }, () => {
    const [along, out] = [random.range(-half, half), random.range(0.6, 1.15)];
    return [along, ground(along, out) + 0.01, out] as const;
  }));

  reachIn(REACHES[number % REACHES.length]!, close, hole, -sunny, inside.ivy);
  if (inside.floor) close.dryLeaves(Array.from({ length: random.int(1, 3) }, () => [random.range(-half - 0.3, half + 0.3), 0, -random.range(0.12, 0.6)] as const));
  return { always: far.planted, near: close.planted };
}

/** The few things that come in through the hole itself. They stay at its edge, on the side the sun isn't. */
function reachIn(what: (typeof REACHES)[number], grower: Grower, { width, height, y }: Hole, shady: number, ivyDown: number): void {
  const { random } = grower;
  const [half, sill, top] = [width / 2, y - height / 2, y + height / 2];
  if (what === "twig") {
    const high = top - height * random.range(0.05, 0.2);
    grower.twig(v3(shady * (half + 0.45), high + 0.1, 0.7), v3(shady * half * random.range(0.3, 0.55), high - 0.08, -0.22), clamp(Math.round(width * 11), 7, 13));
  }
  if (what === "ivy") for (let i = 0; i < 3; i++) {
    const along = shady * (half * (0.95 - i * 0.24)), down = Math.min(ivyDown, sill - 0.08) * random.range(0.45, 1);
    if (down < 0.1) continue;
    const path = [v3(along + shady * 0.12, sill - 0.02, 0.4), v3(along, sill + 0.035, 0.12), v3(along, sill + 0.02, -0.035), v3(along + random.range(-0.06, 0.06), sill - down * 0.5, -0.05), v3(along + random.range(-0.1, 0.1), sill - down, -0.04)];
    grower.ivy(path, (t) => (t < 0.45 ? UP.clone() : v3(0, 0.1, -1)), Math.round(9 + down * 14));
  }
  if (what === "frond") grower.fern([shady * half * 0.8, sill + 0.01, 0.24], clamp(height * 0.5, 0.25, 0.42));
}

/** A hole in the roof looks up into the leaves of a tree. */
function plantAbove({ y, width, height }: Hole, grower: Grower, sunWay: THREE.Vector3 | null): void {
  const { random } = grower;
  const COUNT = 18;
  for (let i = 0; i < COUNT; i++) {
    // Where the tip is. The rest of the branch goes on outwards from there, out of the light.
    const angle = i * 2.4, away = 0.3 + 1.1 * Math.sqrt(i / COUNT), high = y + random.range(0.5, 1.9);
    const [along, aside] = [Math.cos(angle) * (width / 2) * away, Math.sin(angle) * (height / 2) * away];
    if (sunWay) {
      const back = (high - y) / -sunWay.y;
      if (Math.abs(along - sunWay.z * back) < width * 0.35 && Math.abs(aside + sunWay.x * back) < height * 0.35) continue;
    }
    const length = random.range(0.9, 1.3);
    const from = v3(along + Math.cos(angle) * length, high + random.range(-0.1, 0.4), aside + Math.sin(angle) * length);
    grower.branch(from, v3(along, high, aside).sub(from), length, from.clone().add(v3(0, 1.2, 0)), { sway: 0.9 }, true);
  }
}

/** The way to the sun from a hole, in metres for each metre out of its wall. */
function sunSlope(hole: Hole, way: THREE.Vector3): readonly [along: number, up: number] | null {
  const [along, out] = hole.side === "ahead" ? [-way.x, way.z] : [way.z, -(hole.side as number) * way.x];
  return out > 0.12 ? [along / out, -way.y / out] : null;
}
