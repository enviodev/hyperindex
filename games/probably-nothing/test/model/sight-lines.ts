import * as THREE from "three";
import { line } from "../../src/world/line.ts";
import { type Seen, shownMeshes } from "./eye.ts";

/** What something is up to this many metres across is turned with the line where its middle is. Anything larger is bent corner by corner. */
const TURNED_WHOLE = 1;
/** Metres: nobody asks about anything further away than this. */
const FARTHEST = 30;
const isSolid = (material: THREE.Material): boolean => material.visible && !(material instanceof THREE.ShaderMaterial) && (!material.transparent || material.alphaTest > 0) && material.colorWrite;

/** So many triangles share a ball: whoever goes past that meets none of them. */
const TOGETHER = 24;
/** The corners of triangles, one after the other, and the balls that they are in: a middle, and the square of how far they reach. */
interface Triangles {
  corners: Float64Array;
  balls: Float64Array;
}
function withBalls(corners: Float64Array): Triangles {
  const stride = TOGETHER * 9, balls = new Float64Array(Math.ceil(corners.length / stride) * 4);
  for (let at = 0; at * stride < corners.length; at++) {
    const [first, end] = [at * stride, Math.min(corners.length, (at + 1) * stride)];
    for (const axis of [0, 1, 2]) {
      let [low, high] = [Infinity, -Infinity];
      for (let i = first + axis; i < end; i += 3) [low, high] = [Math.min(low, corners[i]!), Math.max(high, corners[i]!)];
      balls[at * 4 + axis] = (low + high) / 2;
    }
    for (let i = first; i < end; i += 3) balls[at * 4 + 3] = Math.max(balls[at * 4 + 3]!, (corners[i]! - balls[at * 4]!) ** 2 + (corners[i + 1]! - balls[at * 4 + 1]!) ** 2 + (corners[i + 2]! - balls[at * 4 + 2]!) ** 2);
  }
  return { corners, balls };
}
/** What a thing looks like in its own space, and the ball that all of it is in. */
interface Shape extends Triangles {
  middle: THREE.Vector3;
  radius: number;
}
const shapes = new WeakMap<THREE.BufferGeometry, Shape>();
function shapeOf(geometry: THREE.BufferGeometry): Shape {
  const known = shapes.get(geometry);
  if (known) return known;
  const { index, attributes: { position }, drawRange } = geometry;
  const [from, to] = [drawRange.start, Math.min(index?.count ?? position!.count, drawRange.start + drawRange.count)];
  const corners = new Float64Array((to - from) * 3);
  for (let i = from; i < to; i++) {
    const corner = index?.getX(i) ?? i;
    corners.set([position!.getX(corner), position!.getY(corner), position!.getZ(corner)], (i - from) * 3);
  }
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const shape = { ...withBalls(corners), middle: geometry.boundingSphere!.center.clone(), radius: geometry.boundingSphere!.radius };
  shapes.set(geometry, shape);
  return shape;
}

/** What a look meets, and where on its triangle: the shares of its second and its third corner. */
export interface Met extends Seen {
  second: number;
  third: number;
}
/** One thing that may be in the way, in the world. */
interface Thing {
  mesh: THREE.Mesh;
  instance: number;
  shape: Shape;
  middle: THREE.Vector3;
  radius: number;
  matrix: THREE.Matrix4;
  /** Made when a look comes near it. */
  toShape: THREE.Matrix4 | null;
  bent: Triangles | null;
  isBent: boolean;
}

/** Looks from one eye at single places, where a whole picture would take too long. It sees what `Picture` sees. */
export class SightLines {
  private readonly things: Thing[] = [];
  private readonly eye: THREE.Vector3;
  constructor(scene: THREE.Object3D, eye: THREE.Vector3) {
    this.eye = eye;
    [bentBefore, bentNow] = [bentNow, new Map()];
    const [own, middle] = [new THREE.Matrix4(), new THREE.Vector3()];
    for (const { mesh, isBent } of shownMeshes(scene)) {
      if (![mesh.material].flat().some(isSolid) || !mesh.geometry.getAttribute("position")) continue;
      const shape = shapeOf(mesh.geometry);
      const many = mesh instanceof THREE.InstancedMesh ? mesh.count : 1;
      for (let instance = 0; instance < many; instance++) {
        const matrix = own.copy(mesh.matrixWorld);
        if (mesh instanceof THREE.InstancedMesh) matrix.multiply(one.fromArray(mesh.instanceMatrix.array, instance * 16));
        const radius = shape.radius * matrix.getMaxScaleOnAxis();
        middle.copy(shape.middle).applyMatrix4(matrix);
        if (!(radius > 0)) continue;
        const world = isBent && line.on && radius < 9 ? line.toWorld(middle, new THREE.Vector3()) : middle.clone();
        if (radius < 9 && world.distanceTo(eye) - radius * 1.15 > FARTHEST) continue;
        this.things.push({ mesh, instance, shape, middle: world, radius: radius < 9 ? radius * 1.15 : Infinity, matrix: matrix.clone(), toShape: null, bent: null, isBent: isBent && line.on });
      }
    }
  }
  /** Everything that a look at any of these places could meet. */
  towards(places: readonly THREE.Vector3[]): Towards {
    const middle = places.reduce((sum, place) => sum.add(place), new THREE.Vector3()).multiplyScalar(1 / places.length);
    const reach = Math.max(...places.map((place) => place.distanceTo(middle)));
    const way = middle.sub(this.eye), long = way.length();
    way.normalize();
    return new Towards(this.eye, this.things.filter((thing) => {
      if (thing.radius === Infinity) return true;
      const to = scratch.copy(thing.middle).sub(this.eye), along = to.dot(way);
      if (along < -thing.radius || along > long + thing.radius + 1) return false;
      return to.addScaledVector(way, -along).length() < thing.radius + reach;
    }));
  }
}
/** Looks that all go about the same way. */
class Towards {
  private readonly eye: THREE.Vector3;
  private readonly things: readonly Thing[];
  constructor(eye: THREE.Vector3, things: readonly Thing[]) {
    [this.eye, this.things] = [eye, things];
  }
  /** The first thing on the way to a place of the world, and as far beyond it as is asked, that nobody `skips`. */
  first(place: THREE.Vector3, { beyond = 0, skips = () => false }: { beyond?: number; skips?: (mesh: THREE.Mesh, instance: number) => boolean } = {}): Met | null {
    const { eye } = this;
    const way = place.clone().sub(eye), long = way.length() + beyond;
    way.normalize();
    let seen: Met | null = null;
    for (const thing of this.things) {
      if (skips(thing.mesh, thing.instance)) continue;
      if (thing.radius !== Infinity) {
        const to = scratch.copy(thing.middle).sub(eye), along = to.dot(way);
        if (along - thing.radius > (seen?.metres ?? long) || to.addScaledVector(way, -along).length() > thing.radius) continue;
      }
      const hit = meet(thing, eye, way, seen?.metres ?? long);
      if (hit) seen = { mesh: thing.mesh, instance: thing.instance, ...hit };
    }
    return seen;
  }
}
const [scratch, one, from, along] = [new THREE.Vector3(), new THREE.Matrix4(), new THREE.Vector3(), new THREE.Vector3()] as const;
/** Where a look meets a thing, if that is nearer than `within`. */
function meet(thing: Thing, eye: THREE.Vector3, way: THREE.Vector3, within: number): Omit<Met, "mesh" | "instance"> | null {
  const { mesh, shape, matrix, isBent } = thing;
  const side = [mesh.material].flat()[0]!.side;
  // Turned inside out by its scale, its faces are the other way round.
  let facing = side === THREE.DoubleSide ? 0 : side === THREE.BackSide ? -1 : 1;
  let { corners, balls }: Triangles = shape;
  if (isBent && thing.radius > TURNED_WHOLE) {
    thing.bent ??= bentCorners(shape, matrix);
    ({ corners, balls } = thing.bent);
    facing *= Math.sign(matrix.determinant());
    from.copy(eye);
    along.copy(way);
  } else {
    thing.toShape ??= turned(thing).invert();
    from.copy(eye).applyMatrix4(thing.toShape);
    along.copy(way).add(eye).applyMatrix4(thing.toShape).sub(from);
  }
  let [nearest, triangle, second, third] = [within, -1, 0, 0];
  const [ox, oy, oz, dx, dy, dz] = [from.x, from.y, from.z, along.x, along.y, along.z];
  const long = dx * dx + dy * dy + dz * dz;
  for (let i = 0; i < corners.length; i += 9) {
    if (i % (TOGETHER * 9) === 0) {
      const ball = (i / (TOGETHER * 9)) * 4, cx = balls[ball]! - ox, cy = balls[ball + 1]! - oy, cz = balls[ball + 2]! - oz;
      const share = (cx * dx + cy * dy + cz * dz) / long;
      if ((cx - dx * share) ** 2 + (cy - dy * share) ** 2 + (cz - dz * share) ** 2 > balls[ball + 3]! * 1.0001) {
        i += (TOGETHER - 1) * 9;
        continue;
      }
    }
    const ax = corners[i]!, ay = corners[i + 1]!, az = corners[i + 2]!;
    const ux = corners[i + 3]! - ax, uy = corners[i + 4]! - ay, uz = corners[i + 5]! - az;
    const vx = corners[i + 6]! - ax, vy = corners[i + 7]! - ay, vz = corners[i + 8]! - az;
    const px = dy * vz - dz * vy, py = dz * vx - dx * vz, pz = dx * vy - dy * vx;
    const area = ux * px + uy * py + uz * pz;
    if (area === 0 || (facing !== 0 && area * facing < 0)) continue;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const u = (sx * px + sy * py + sz * pz) / area;
    if (u < 0 || u > 1) continue;
    const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux;
    const v = (dx * qx + dy * qy + dz * qz) / area;
    if (v < 0 || u + v > 1) continue;
    const metres = (vx * qx + vy * qy + vz * qz) / area;
    if (metres > NEAR && metres < nearest) [nearest, triangle, second, third] = [metres, i / 9, u, v];
  }
  return triangle < 0 ? null : { metres: nearest, triangle, second, third };
}
/** Of the ride's camera. */
const NEAR = 0.03;
function turned({ matrix, isBent, shape }: Thing): THREE.Matrix4 {
  if (!isBent) return matrix.clone();
  const { z } = scratch.copy(shape.middle).applyMatrix4(matrix);
  return new THREE.Matrix4().makeTranslation(0, 0, -z).premultiply(line.frame(z)).multiply(matrix);
}
/** What stands still is the same for the next eye. Only the last two eyes' are kept: there are many of them, and they are large. */
let [bentNow, bentBefore] = [new Map<string, Triangles>(), new Map<string, Triangles>()];
const numbers = new WeakMap<Shape, number>();
let shapesSeen = 0;
function bentCorners(shape: Shape, matrix: THREE.Matrix4): Triangles {
  if (!numbers.has(shape)) numbers.set(shape, shapesSeen++);
  // Each ride has another line.
  const key = [numbers.get(shape), ...line.frame(matrix.elements[14]!).elements, ...matrix.elements].join();
  const known = bentNow.get(key) ?? bentBefore.get(key);
  if (known) {
    bentNow.set(key, known);
    return known;
  }
  const corners = new Float64Array(shape.corners.length);
  for (let i = 0; i < corners.length; i += 3) {
    const { x, y, z } = line.toWorld(scratch.fromArray(shape.corners, i).applyMatrix4(matrix), scratch);
    [corners[i], corners[i + 1], corners[i + 2]] = [x, y, z];
  }
  const triangles = withBalls(corners);
  bentNow.set(key, triangles);
  return triangles;
}
