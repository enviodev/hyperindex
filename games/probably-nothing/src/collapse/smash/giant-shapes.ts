import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";

// Something that has stood in a wood for a very long time, as numbers: how far every place is from its skin. The skin
// itself is laid where that is nothing, all in one piece, so there is no seam at any joint.

export type Triple = readonly [x: number, y: number, z: number];
/** Metres from a place to the skin of something, less than nothing inside of it. */
export type Distance = (x: number, y: number, z: number) => number;

/** Between two ends, each as thick as its own radius. After Inigo Quilez, "Round cone". */
export function limb([ax, ay, az]: Triple, [bx, by, bz]: Triple, from: number, to: number): Distance {
  const [cx, cy, cz] = [bx - ax, by - ay, bz - az];
  const long = cx * cx + cy * cy + cz * cz;
  const less = from - to;
  const slant = long - less * less;
  const share = 1 / long;
  return (x, y, z) => {
    const [px, py, pz] = [x - ax, y - ay, z - az];
    const along = px * cx + py * cy + pz * cz;
    const past = along - long;
    const [ox, oy, oz] = [px * long - cx * along, py * long - cy * along, pz * long - cz * along];
    const off = ox * ox + oy * oy + oz * oz;
    const [before, after] = [along * along * long, past * past * long];
    const edge = Math.sign(less) * less * less * off;
    if (Math.sign(past) * slant * after > edge) return Math.sqrt(off + after) * share - to;
    if (Math.sign(along) * slant * before < edge) return Math.sqrt(off + before) * share - from;
    return (Math.sqrt(off * slant * share) + along * less) * share - from;
  };
}
/** An egg. */
export const egg = ([ax, ay, az]: Triple, [rx, ry, rz]: Triple): Distance => (x, y, z) => {
  const [px, py, pz] = [(x - ax) / rx, (y - ay) / ry, (z - az) / rz];
  const near = Math.sqrt(px * px + py * py + pz * pz);
  return (near * (near - 1)) / Math.max(Math.sqrt((px / rx) ** 2 + (py / ry) ** 2 + (pz / rz) ** 2), 1e-6);
};
const melted = (one: number, other: number, over: number): number => {
  const share = Math.max(over - Math.abs(one - other), 0) / over;
  return Math.min(one, other) - share * share * over * 0.25;
};

/** The first of them, with a hollow wherever one of the others is. */
export const hollowed = (whole: Distance, hollows: readonly Distance[]): Distance => (x, y, z) => hollows.reduce((left, hollow) => -melted(-left, hollow(x, y, z), 0.5), whole(x, y, z));

const chance = (x: number, y: number, z: number): number => {
  let hash = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483629)) | 0;
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return ((hash ^ (hash >>> 16)) & 0xffffff) / 0xffffff;
};
function lattice(x: number, y: number, z: number): number {
  const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [u, v, w] = [x - i, y - j, z - k].map((t) => t * t * (3 - 2 * t)) as [number, number, number];
  const row = (b: number, c: number) => lerp(chance(i, j + b, k + c), chance(i + 1, j + b, k + c), u);
  return lerp(lerp(row(0, 0), row(1, 0), v), lerp(row(0, 1), row(1, 1), v), w);
}
/** Broad soft patches, from 0 to 1. */
export const patches = (x: number, y: number, z: number): number => 0.5 * lattice(x, y, z) + 0.3 * lattice(x * 2.1, y * 2.1, z * 2.1) + 0.2 * lattice(x * 4.3, y * 4.3, z * 4.3);

/** One part of a body, and the joint that it goes with. */
export interface Part<Joint extends string> {
  joint: Joint;
  distance: Distance;
  /** Metres over which it runs into everything before it in the list. */
  melts: number;
}
const COLORS = { bark: "#6a5e4f", dark: "#453c31", moss: "#66793a", nail: "#6f6454", leaf: "#5e6e2e", shade: "#3f4a22" };
const [BARK, DARK, MOSS] = [COLORS.bark, COLORS.dark, COLORS.moss].map((color) => new THREE.Color(color)) as [THREE.Color, THREE.Color, THREE.Color];
/** Wet bark, and moss where rain would lie. `mossy` is how much of that there is, from 0 to 1. */
export function barkAt([x, y, z]: Triple, up: number, mossy: number, into: THREE.Color): THREE.Color {
  const isMossy = smoothstep(0.35, 0.85, up) * smoothstep(0.62 - 0.2 * mossy, 0.74 - 0.16 * mossy, patches(x * 1.7 + 3, y * 1.7 + 1, z * 1.7 + 7)) * Math.min(1, mossy * 1.6);
  return into.copy(BARK).lerp(DARK, smoothstep(0.25, 0.75, patches(x * 0.55, y * 0.55, z * 0.55))).lerp(MOSS, isMossy * 0.85);
}

/** How finely the skin is laid along one way, in metres from one stop to the next. Between two stops it changes evenly. */
export type Mesh = readonly (readonly [at: number, step: number])[];
function stopsOf(mesh: Mesh): Float32Array {
  const stops = [mesh[0]![0]];
  for (const [i, [to, step]] of mesh.slice(1).entries()) {
    const [from, first] = mesh[i]!;
    while (stops.at(-1)! < to - 1e-6) stops.push(stops.at(-1)! + lerp(first, step, clamp((stops.at(-1)! - from) / (to - from), 0, 1)));
  }
  return Float32Array.from(stops);
}
/** A block of this many stops each way is left out whole if its middle is far from any skin, and else only asks what is near it. */
const BLOCK = 4;
/** An egg is not quite as far away as it says. */
const SLACK = 1.5;

export interface Skin<Joint extends string> {
  parts: readonly Part<Joint>[];
  mesh: readonly [x: Mesh, y: Mesh, z: Mesh];
  /** The joint that each hangs from. Only two that hang together share a fold. */
  hangsFrom: Readonly<Record<Joint, Joint | null>>;
  /** Metres over which a fold is shared. */
  folds: number;
  colorAt(at: Triple, up: number, into: THREE.Color): THREE.Color;
}
/** Lays the skin: one point in each cell that it goes through ("naive surface nets"), moved onto it. */
export function skinOf<Joint extends string>({ parts, mesh, hangsFrom, folds, colorAt }: Skin<Joint>, joints: readonly Joint[]): THREE.BufferGeometry {
  const most = Math.max(...parts.map(({ melts }) => melts));
  const distanceOf = (some: readonly Part<Joint>[]): Distance => (x, y, z) => {
    let near = Infinity;
    for (const { distance: to, melts } of some) near = near === Infinity ? to(x, y, z) : melted(near, to(x, y, z), melts);
    return near;
  };
  const [xs, ys, zs] = mesh.map(stopsOf) as [Float32Array, Float32Array, Float32Array];
  const [nx, ny, nz] = [xs.length, ys.length, zs.length];
  const values = new Float32Array(nx * ny * nz);
  const placeOf = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  // What is far from a block says nothing about it, and that is nearly all of a hand.
  const blocks: Distance[] = [];
  /** Those that the skin goes through. */
  const crossed: (readonly [i: number, j: number, k: number])[] = [];
  const blockOf = (i: number, j: number, k: number) => Math.floor(i / BLOCK) + Math.ceil(nx / BLOCK) * (Math.floor(j / BLOCK) + Math.ceil(ny / BLOCK) * Math.floor(k / BLOCK));
  for (let bk = 0; bk < nz; bk += BLOCK) for (let bj = 0; bj < ny; bj += BLOCK) for (let bi = 0; bi < nx; bi += BLOCK) {
    // One more than its own, for whatever the skin does between it and the next.
    const [ei, ej, ek] = [Math.min(bi + BLOCK, nx - 1), Math.min(bj + BLOCK, ny - 1), Math.min(bk + BLOCK, nz - 1)];
    const [x, y, z] = [(xs[bi]! + xs[ei]!) / 2, (ys[bj]! + ys[ej]!) / 2, (zs[bk]! + zs[ek]!) / 2];
    const around = Math.hypot(xs[ei]! - xs[bi]!, ys[ej]! - ys[bj]!, zs[ek]! - zs[bk]!) / 2;
    const metres = parts.map(({ distance }) => distance(x, y, z));
    const least = Math.min(...metres);
    const distance = distanceOf(parts.filter((_, i) => metres[i]! < Math.max(least, 0) + (around * 2 + most) * SLACK));
    const middle = distance(x, y, z);
    const isFar = Math.abs(middle) > around * SLACK + 0.05;
    blocks[blockOf(bi, bj, bk)] = distance;
    if (!isFar) crossed.push([bi, bj, bk]);
    for (let k = bk; k < Math.min(bk + BLOCK, nz); k++) for (let j = bj; j < Math.min(bj + BLOCK, ny); j++) for (let i = bi; i < Math.min(bi + BLOCK, nx); i++) values[placeOf(i, j, k)] = isFar ? middle : distance(xs[i]!, ys[j]!, zs[k]!);
  }

  const points: number[] = [];
  const normals: number[] = [];
  const cells = new Int32Array(values.length).fill(-1);
  const normal = new THREE.Vector3();
  const slopeAt = (distance: Distance, x: number, y: number, z: number): THREE.Vector3 => {
    const e = 0.03;
    return normal.set(distance(x + e, y, z) - distance(x - e, y, z), distance(x, y + e, z) - distance(x, y - e, z), distance(x, y, z + e) - distance(x, y, z - e)).normalize();
  };
  const everyCell = (first: number, visit: (i: number, j: number, k: number) => void): void => {
    for (const [bi, bj, bk] of crossed) {
      for (let k = Math.max(first, bk); k < Math.min(bk + BLOCK, nz - 1); k++) for (let j = Math.max(first, bj); j < Math.min(bj + BLOCK, ny - 1); j++) for (let i = Math.max(first, bi); i < Math.min(bi + BLOCK, nx - 1); i++) visit(i, j, k);
    }
  };
  everyCell(0, (i, j, k) => {
    let inside = 0;
    for (let corner = 0; corner < 8; corner++) if (values[placeOf(i + (corner & 1), j + ((corner >> 1) & 1), k + (corner >> 2))]! < 0) inside++;
    if (inside === 0 || inside === 8) return;
    let [sx, sy, sz, count] = [0, 0, 0, 0];
    for (const [a, b] of EDGES) {
      const [one, other] = [values[placeOf(i + (a & 1), j + ((a >> 1) & 1), k + (a >> 2))]!, values[placeOf(i + (b & 1), j + ((b >> 1) & 1), k + (b >> 2))]!];
      if (one < 0 === other < 0) continue;
      const share = one / (one - other);
      sx += lerp(xs[i + (a & 1)]!, xs[i + (b & 1)]!, share);
      sy += lerp(ys[j + ((a >> 1) & 1)]!, ys[j + ((b >> 1) & 1)]!, share);
      sz += lerp(zs[k + (a >> 2)]!, zs[k + (b >> 2)]!, share);
      count++;
    }
    let [x, y, z] = [sx / count, sy / count, sz / count];
    const distance = blocks[blockOf(i, j, k)]!;
    const off = clamp(distance(x, y, z), -0.1, 0.1);
    slopeAt(distance, x, y, z);
    [x, y, z] = [x - normal.x * off, y - normal.y * off, z - normal.z * off];
    cells[placeOf(i, j, k)] = points.length / 3;
    points.push(x, y, z);
    normals.push(normal.x, normal.y, normal.z);
  });
  const index: number[] = [];
  const step = [1, nx, nx * ny] as const;
  everyCell(1, (i, j, k) => {
    const here = placeOf(i, j, k);
    for (let axis = 0; axis < 3; axis++) {
      const [one, other] = [values[here]!, values[here + step[axis]!]!];
      if (one < 0 === other < 0) continue;
      const [u, v] = [step[(axis + 1) % 3]!, step[(axis + 2) % 3]!];
      const [a, b, c, d] = [cells[here - u - v]!, cells[here - v]!, cells[here]!, cells[here - u]!];
      index.push(...(one < 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
    }
  });

  const count = points.length / 3;
  const [colors, boneIndex, boneWeight] = [new Float32Array(count * 3), new Uint16Array(count * 4), new Float32Array(count * 4)];
  const color = new THREE.Color();
  const own = joints.map((joint) => parts.filter((part) => part.joint === joint).map((part) => part.distance));
  const isNextTo = (one: Joint, other: Joint) => one === other || hangsFrom[one] === other || hangsFrom[other] === one;
  for (let i = 0; i < count; i++) {
    const at = [points[i * 3]!, points[i * 3 + 1]!, points[i * 3 + 2]!] as const;
    colorAt(at, normals[i * 3 + 1]!, color).toArray(colors, i * 3);
    const near = own.map((distances) => distances.reduce((least, to) => Math.min(least, to(...at)), Infinity));
    const nearest = near.indexOf(Math.min(...near));
    const shares = near.map((metres, j) => ({ j, share: isNextTo(joints[nearest]!, joints[j]!) ? Math.exp((near[nearest]! - metres) / folds) : 0 })).sort((one, other) => other.share - one.share).slice(0, 4);
    const all = shares.reduce((sum, { share }) => sum + share, 0);
    for (const [slot, { j, share }] of shares.entries()) [boneIndex[i * 4 + slot], boneWeight[i * 4 + slot]] = [j, share / all];
  }
  return new THREE.BufferGeometry()
    .setAttribute("position", new THREE.Float32BufferAttribute(points, 3)).setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3)).setAttribute("color", new THREE.BufferAttribute(colors, 3))
    .setAttribute("skinIndex", new THREE.BufferAttribute(boneIndex, 4)).setAttribute("skinWeight", new THREE.BufferAttribute(boneWeight, 4)).setIndex(index);
}
/** The corners of a cell are numbered by the bits of x, y and z. */
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]] as const;

// ---- What grows on it ----

/** Something small that goes with one joint, in one colour or from one below to another on top. */
export function grown(shape: THREE.BufferGeometry, joint: number, below: THREE.ColorRepresentation, above = below): THREE.BufferGeometry {
  const geometry = shape.index ? shape : shape.setIndex(Array.from({ length: shape.getAttribute("position").count }, (_, i) => i));
  for (const name of Object.keys(geometry.attributes)) if (name !== "position" && name !== "normal") geometry.deleteAttribute(name);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const position = geometry.getAttribute("position");
  const [from, to, color] = [new THREE.Color(below), new THREE.Color(above), new THREE.Color()];
  const colors = Float32Array.from({ length: position.count * 3 }, () => 0);
  for (let i = 0; i < position.count; i++) color.copy(from).lerp(to, (position.getY(i) - min.y) / Math.max(max.y - min.y, 1e-6)).toArray(colors, i * 3);
  return geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3))
    .setAttribute("skinIndex", new THREE.BufferAttribute(Uint16Array.from({ length: position.count * 4 }, (_, i) => (i % 4 ? 0 : joint)), 4))
    .setAttribute("skinWeight", new THREE.BufferAttribute(Float32Array.from({ length: position.count * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
}
/** Small, flat and dull: larger or paler it would be the pad of a paw. It lies on +y, and its tip is at +z. */
export const nailShape = (radius: number): THREE.BufferGeometry => new THREE.SphereGeometry(radius, 12, 7).scale(0.46, 0.13, 0.52);
export const NAIL = COLORS.nail;
/** Grass, a few blades of it, round a place. */
export function tuft([x, y, z]: Triple, high: number, joint: number, seed: number): THREE.BufferGeometry {
  return mergeGeometries(Array.from({ length: 5 }, (_, i) => {
    const [turn, tall] = [i * 2.4 + seed, high * (0.6 + 0.5 * chance(i, seed, 1))];
    return grown(new THREE.ConeGeometry(0.055 * high, tall, 4).translate(0, tall / 2, 0).rotateZ(0.45 * (chance(i, seed, 2) - 0.3)).rotateY(turn).translate(x + Math.cos(turn) * 0.09 * high, y - 0.05, z + Math.sin(turn) * 0.09 * high), joint, COLORS.shade, COLORS.leaf);
  }))!;
}
/** Moss that hangs down, as long as it has had centuries to grow: one strand, thick where it begins. */
export function strand([x, y, z]: Triple, [dx, dy, dz]: Triple, thick: number, joint: number): THREE.BufferGeometry {
  const way = new THREE.Vector3(dx, dy, dz);
  const long = way.length();
  return grown(new THREE.ConeGeometry(thick, long, 5, 1, true).translate(0, long / 2, 0).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.normalize())).translate(x, y, z), joint, COLORS.shade);
}
/** A tree that has come up there. It is as high as somebody who has never heard of any of this. */
export function littleTree([x, y, z]: Triple, high: number, joint: number, seed: number): THREE.BufferGeometry {
  const crown = [0, 1, 2, 3, 4].map((i) => {
    const ball = new THREE.IcosahedronGeometry(1, 2);
    const position = ball.getAttribute("position");
    for (let p = 0; p < position.count; p++) {
      const [px, py, pz] = [position.getX(p), position.getY(p), position.getZ(p)];
      const grow = 0.78 + 0.44 * patches(px * 1.9 + seed + i * 5, py * 1.9 + 9, pz * 1.9 + 9);
      position.setXYZ(p, px * grow, py * grow, pz * grow);
    }
    ball.computeVertexNormals();
    return grown(ball.scale((0.42 - 0.035 * i) * high, (0.32 - 0.02 * i) * high, (0.4 - 0.03 * i) * high).translate(x + [-0.2, 0.24, -0.02, 0.14, -0.06][i]! * high, y + (0.55 + 0.14 * i) * high, z + [0.05, -0.1, 0.16, 0, -0.08][i]! * high), joint, COLORS.shade, COLORS.leaf);
  });
  return mergeGeometries([grown(new THREE.CylinderGeometry(0.04 * high, 0.07 * high, 0.8 * high, 6).translate(x, y + 0.25 * high, z), joint, DARK), ...crown])!;
}
export const joined = (shapes: readonly THREE.BufferGeometry[]): THREE.BufferGeometry => mergeGeometries([...shapes])!;
