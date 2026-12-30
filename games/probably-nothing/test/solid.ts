import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

// What is inside of what, and by how much: worked out from the triangles that are drawn, not from boxes round them.
// A part that is open, such as a label, a cloth or a jar without a lid, can be inside something. Nothing can be inside it.

/** Points on the skin of a part: at least so many, and at least one for each square with sides of so many metres, but no more than `most`. */
const SKIN = { least: 400, apart: 0.03, most: 6000 };
/** Metres within which two corners are the same corner. */
const SAME = 1e-4;
/** How many places of each part an eye looks at, and the metres before one of them at which nothing is in front of it any more. */
const [LOOKS, NEAR_ENOUGH] = [90, 0.005];
/** Not along any edge that somebody would draw. */
const ANY_WAY = new THREE.Vector3(0.4131, 0.8397, 0.3527).normalize();

interface Skin {
  /** Of all of its triangles, three to each. In its own space, like the rest. */
  corners: Float32Array;
  /** Evenly spread over it, and after those every corner once. */
  points: Float32Array;
  even: number;
  box: THREE.Box3;
  /** Of its pieces that are closed. Null if none is. */
  closed: MeshBVH | null;
}
interface Piece {
  skin: Skin;
  matrix: THREE.Matrix4;
  back: THREE.Matrix4;
  /** Metres for one of its own. */
  size: number;
  box: THREE.Box3;
}
/** Something as it stands at one moment. */
export interface Solid {
  name: string;
  pieces: readonly Piece[];
  /** In the world. */
  box: THREE.Box3;
}

const skins = new WeakMap<THREE.BufferGeometry, Skin>();
function skinOf(geometry: THREE.BufferGeometry): Skin {
  const known = skins.get(geometry);
  if (known) return known;
  const { index } = geometry;
  const from = geometry.getAttribute("position");
  const count = index?.count ?? from.count;
  const corners = new Float32Array(count * 3);
  const corner = new THREE.Vector3();
  for (let i = 0; i < count; i++) corner.fromBufferAttribute(from, index ? index.getX(i) : i).toArray(corners, i * 3);
  const same = sameCorners(corners);
  const closed = closedOf(corners, same);
  const [points, even] = spread(corners, same);
  const skin: Skin = { corners, points, even, box: new THREE.Box3().setFromArray(corners as unknown as number[]), closed: closed.length ? new MeshBVH(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(closed, 3))) : null };
  skins.set(geometry, skin);
  return skin;
}
/** For every corner which one it is, counted from 0. */
function sameCorners(corners: Float32Array): number[] {
  const ids = new Map<string, number>();
  return Array.from({ length: corners.length / 3 }, (_, i) => {
    const key = [0, 1, 2].map((axis) => Math.round(corners[i * 3 + axis]! / SAME)).join();
    return ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  });
}
/** The triangles of those pieces in which every edge is walked as often one way as the other. */
function closedOf(corners: Float32Array, corner: readonly number[]): Float32Array {
  const many = corner.reduce((most, id) => Math.max(most, id), 0) + 1;
  const parent = Array.from({ length: many }, (_, i) => i);
  const root = (id: number): number => {
    while (parent[id] !== id) id = parent[id] = parent[parent[id]!]!;
    return id;
  };
  const edges = new Map<number, number>();
  const isThin = (i: number) => corner[i] === corner[i + 1] || corner[i + 1] === corner[i + 2] || corner[i] === corner[i + 2];
  for (let i = 0; i < corner.length; i += 3) {
    if (isThin(i)) continue;
    for (const [a, b] of [[corner[i]!, corner[i + 1]!], [corner[i + 1]!, corner[i + 2]!], [corner[i + 2]!, corner[i]!]] as const) {
      parent[root(a)] = root(b);
      const key = Math.min(a, b) * many + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  const open = new Set([...edges].filter(([, walked]) => walked !== 0).map(([key]) => root(Math.floor(key / many))));
  const kept: number[] = [];
  for (let i = 0; i < corner.length; i += 3) if (!isThin(i) && !open.has(root(corner[i]!))) for (let j = i * 3; j < i * 3 + 9; j++) kept.push(corners[j]!);
  return Float32Array.from(kept);
}
/** Halton's numbers: spread evenly, and the same each time. */
function between0And1(i: number, base: number): number {
  let [part, share] = [0, 1 / base];
  for (let left = i + 1; left > 0; left = Math.floor(left / base), share /= base) part += (left % base) * share;
  return part;
}
function spread(corners: Float32Array, same: readonly number[]): [Float32Array, number] {
  const triangle = new THREE.Triangle();
  const upTo: number[] = [];
  let area = 0;
  const load = (i: number) => (triangle.a.fromArray(corners, i), triangle.b.fromArray(corners, i + 3), triangle.c.fromArray(corners, i + 6), triangle);
  for (let i = 0; i < corners.length; i += 9) upTo.push((area += load(i).getArea()));
  const many = Math.round(Math.min(SKIN.most, Math.max(SKIN.least, area / SKIN.apart ** 2)));
  const once = [...new Map(same.map((id, i) => [id, i])).values()];
  const points = new Float32Array((many + once.length) * 3);
  const at = new THREE.Vector3();
  for (let i = 0, nth = 0; i < many; i++) {
    while (nth < upTo.length - 1 && upTo[nth]! < ((i + 0.5) / many) * area) nth++;
    const { a, b, c } = load(nth * 9);
    const [out, along] = [Math.sqrt(between0And1(i, 2)), between0And1(i, 3)];
    at.set(0, 0, 0).addScaledVector(a, 1 - out).addScaledVector(b, out * (1 - along)).addScaledVector(c, out * along).toArray(points, i * 3);
  }
  for (const [i, nth] of once.entries()) points.set(corners.subarray(nth * 3, nth * 3 + 3), (many + i) * 3);
  return [points, many];
}

function pieceOf(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): Piece {
  const skin = skinOf(geometry);
  return { skin, matrix: matrix.clone(), back: matrix.clone().invert(), size: Math.cbrt(Math.abs(matrix.determinant())), box: skin.box.clone().applyMatrix4(matrix) };
}
/** From shapes that are drawn many times, or are in no scene. */
export function solidFrom(name: string, pieces: readonly { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[]): Solid {
  const made = pieces.map(({ geometry, matrix }) => pieceOf(geometry, matrix));
  return { name, pieces: made, box: made.reduce((all, { box }) => all.union(box), new THREE.Box3()) };
}
/** Everything that is drawn of it at this moment. Null if that is nothing. */
export function solidOf(object: THREE.Object3D, name = object.name): Solid | null {
  object.updateWorldMatrix(true, true);
  const pieces: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[] = [];
  const instance = new THREE.Matrix4();
  object.traverseVisible((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    if (!(node instanceof THREE.InstancedMesh)) return void pieces.push({ geometry: node.geometry, matrix: node.matrixWorld });
    for (let i = 0; i < node.count; i++) pieces.push({ geometry: node.geometry, matrix: (node.getMatrixAt(i, instance), new THREE.Matrix4().multiplyMatrices(node.matrixWorld, instance)) });
  });
  const seen = pieces.filter(({ matrix }) => Math.abs(matrix.determinant()) > 1e-6);
  return seen.length ? solidFrom(name, seen) : null;
}

/** Each corner and each point of its skin, in the world. */
export function eachPoint({ pieces }: Solid, tell: (at: THREE.Vector3) => void): void {
  const at = new THREE.Vector3();
  for (const { skin: { points }, matrix } of pieces) for (let i = 0; i < points.length; i += 3) tell(at.fromArray(points, i).applyMatrix4(matrix));
}
const ray = new THREE.Ray();
/** How often a skin goes round a place. 0 is outside. */
function goesRound(closed: MeshBVH, at: THREE.Vector3): number {
  ray.origin.copy(at);
  ray.direction.copy(ANY_WAY);
  let round = 0;
  for (const { face } of closed.raycast(ray, THREE.DoubleSide)) round += Math.sign(face!.normal.dot(ANY_WAY));
  return round;
}
const nearest = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
/** Metres to the nearest skin of whichever piece a place is inside of. 0: it is outside of them all. */
export function depthAt({ pieces }: Solid, place: THREE.Vector3): number {
  let deepest = 0;
  for (const { skin: { closed, box }, back, size, box: around } of pieces) {
    if (!closed || !around.containsPoint(place)) continue;
    own.copy(place).applyMatrix4(back);
    if (!box.containsPoint(own) || goesRound(closed, own) === 0) continue;
    deepest = Math.max(deepest, closed.closestPointToPoint(own, nearest)!.distance * size);
  }
  return deepest;
}
const [own, place] = [new THREE.Vector3(), new THREE.Vector3()];
/** How many metres the skin of one goes into another, and where. */
export function depth(one: Solid, other: Solid): { metres: number; at: THREE.Vector3 } {
  const deepest = { metres: 0, at: new THREE.Vector3() };
  if (!one.box.intersectsBox(other.box)) return deepest;
  for (const { skin: { points }, matrix, box } of one.pieces) {
    if (!box.intersectsBox(other.box)) continue;
    for (let i = 0; i < points.length; i += 3) {
      place.fromArray(points, i).applyMatrix4(matrix);
      if (!other.box.containsPoint(place)) continue;
      const metres = depthAt(other, place);
      if (metres > deepest.metres) Object.assign(deepest, { metres, at: place.clone() });
    }
  }
  return deepest;
}
/** The share of the skin of one that is outside of all the others. */
export function shareOutside(one: Solid, others: readonly Solid[]): number {
  let [all, outside] = [0, 0];
  const near = others.filter(({ box }) => box.intersectsBox(one.box));
  for (const { skin: { points, even }, matrix } of one.pieces)
    for (let i = 0; i < even * 3; i += 3) {
      place.fromArray(points, i).applyMatrix4(matrix);
      all++;
      outside += Number(near.every((other) => depthAt(other, place) === 0));
    }
  return outside / all;
}
/** Whether the skins of two come within so many metres of each other, or one is inside the other. */
export function touches(one: Solid, other: Solid, metres: number): boolean {
  const reaches = (from: Solid, to: Solid) =>
    from.pieces.some(({ skin: { points }, matrix, box }) => {
      const near = to.pieces.filter((piece) => piece.box.clone().expandByScalar(metres).intersectsBox(box));
      if (!near.length) return false;
      for (let i = 0; i < points.length; i += 3) {
        place.fromArray(points, i).applyMatrix4(matrix);
        if (near.some((piece) => piece.box.distanceToPoint(place) <= metres && farFrom(piece, place) <= metres)) return true;
      }
      return false;
    });
  return reaches(one, other) || reaches(other, one) || depth(one, other).metres > 0 || depth(other, one).metres > 0;
}
const whole = new WeakMap<Skin, MeshBVH>();
function skinTree(skin: Skin): MeshBVH {
  let tree = whole.get(skin);
  if (!tree) whole.set(skin, (tree = new MeshBVH(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(skin.corners.slice(), 3)))));
  return tree;
}
/** Metres from a place to the nearest skin of a piece, open or not. */
function farFrom({ skin, back, size }: Piece, at: THREE.Vector3): number {
  return skinTree(skin).closestPointToPoint(own.copy(at).applyMatrix4(back), nearest)!.distance * size;
}
/** Metres along a line to the first skin that it meets, seen from either side. */
export function firstHit(solids: readonly Solid[], from: THREE.Vector3, towards: THREE.Vector3): number {
  let first = Infinity;
  ray.origin.copy(from);
  ray.direction.copy(towards);
  for (const { pieces } of solids)
    for (const piece of pieces) {
      if (!ray.intersectsBox(piece.box)) continue;
      const local = ray.clone().applyMatrix4(piece.back);
      const hit = skinTree(piece.skin).raycastFirst(local, THREE.DoubleSide);
      if (hit) first = Math.min(first, hit.point.applyMatrix4(piece.matrix).distanceTo(from));
    }
  return first;
}
/** Of what an eye would see of something that stood alone, the share that it sees past the others. */
export function shareSeen(thing: Solid, others: readonly Solid[], eye: THREE.Vector3): number {
  let [alone, seen] = [0, 0];
  for (const { skin: { points, even }, matrix } of thing.pieces) {
    const every = Math.max(1, Math.floor(even / LOOKS)) * 3;
    for (let i = 0; i < even * 3; i += every) {
      place.fromArray(points, i).applyMatrix4(matrix).sub(eye);
      const far = place.length() - NEAR_ENOUGH;
      const look = place.normalize().clone();
      if (firstHit([thing], eye, look) < far) continue;
      alone++;
      seen += Number(firstHit(others, eye, look) >= far);
    }
  }
  return alone ? seen / alone : 0;
}
