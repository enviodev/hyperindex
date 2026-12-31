import * as CANNON from "cannon-es";
import * as THREE from "three";
import type { MadeOf } from "../engine/toy-sounds.ts";
import { isLabel, piecesOf } from "../world/workshop.ts";
import { type SolidPiece, solidsOf } from "./solids-of.ts";

// What toys bounce off and lie on. A body for each thing that moves by itself, which is in the way only while a toy is near it.

/** The group of whatever stands about. It only ever meets toys, which are in the group that things are in by themselves. */
const STANDING_GROUP = 4;
const TOYS_GROUP = 1;
/** Boxes of one scene. The largest go first. */
const MOST_BOXES = 160;
/** Metres: between two steps a toy goes through whatever is thinner. */
const THINNEST = 0.08;
/** Metres a second at which a thing of a scene pushes a toy at most, and the metres from one picture to the next that nothing moves: then its scene has begun again. */
const PUSHES = 3;
const JUMPS = 0.5;
/** Share of its size that a thing may grow before its boxes are made again. */
const GROWS = 0.02;
/** Metres from a toy in which something is in its way. */
const NEAR = 0.6;

const sounds = new WeakMap<CANNON.Shape, MadeOf>();
/** What a body is made of where it has been hit, if anybody has said so. cannon-es mixes up now and then which of the two shapes is whose. */
export function madeOfAt({ shapes }: CANNON.Body, { si, sj }: CANNON.ContactEquation): MadeOf | null {
  const shape = [si, sj].find((one) => shapes.includes(one));
  return (shape && sounds.get(shape)) ?? null;
}
type Piece = Pick<SolidPiece, "half" | "at" | "turn" | "isBall"> & { madeOf?: MadeOf };

function bodyOf(pieces: readonly Piece[], type: CANNON.BodyType): CANNON.Body {
  const body = new CANNON.Body({ type, mass: 0, collisionFilterGroup: STANDING_GROUP, collisionFilterMask: TOYS_GROUP });
  for (const { half, at, turn, isBall, madeOf } of pieces) {
    const shape = isBall ? new CANNON.Sphere(half.x) : new CANNON.Box(new CANNON.Vec3(...half.toArray()));
    if (madeOf) sounds.set(shape, madeOf);
    body.addShape(shape, new CANNON.Vec3(...at.toArray()), new CANNON.Quaternion(...turn.toArray()));
  }
  return body;
}
function boxOf(pieces: readonly Piece[]): THREE.Box3 {
  const [box, one, matrix] = [new THREE.Box3(), new THREE.Box3(), new THREE.Matrix4()];
  for (const { half, at, turn } of pieces) box.union(one.set(half.clone().negate(), half).applyMatrix4(matrix.compose(at, turn, ONE)));
  return box;
}
const ONE = new THREE.Vector3(1, 1, 1);

/** Something with a body, and where it is. */
export abstract class Standing {
  body: CANNON.Body;
  /** Round all of it, in line space. */
  readonly box = new THREE.Box3();
  constructor(body: CANNON.Body) {
    this.body = body;
  }
  isNear(at: CANNON.Vec3, radius: number): boolean {
    return this.box.distanceToPoint(spot.set(at.x, at.y, at.z)) < radius + NEAR;
  }
}
const spot = new THREE.Vector3();
/** What never moves: the shelves and the pillars of a hall. */
export class StandsStill extends Standing {
  constructor(pieces: readonly Piece[]) {
    super(bodyOf(pieces, CANNON.Body.STATIC));
    this.box.copy(boxOf(pieces));
  }
}

/** What is somewhere else in the next picture. It pushes with the speed that it has. */
export class Moves extends Standing {
  /** In its own space. */
  private own = new THREE.Box3();
  private readonly was = { at: new THREE.Vector3(), turn: new THREE.Quaternion() };
  private readonly now = { at: new THREE.Vector3(), turn: new THREE.Quaternion() };
  private readonly size = new THREE.Vector3(1, 1, 1);
  private readonly made = new THREE.Vector3();
  private readonly pieces: (size: THREE.Vector3) => readonly Piece[];
  /** Where it was put last, if that was in the picture before this one. */
  private isKnown = false;

  constructor(pieces: (size: THREE.Vector3) => readonly Piece[]) {
    super(new CANNON.Body());
    this.pieces = pieces;
  }
  /** Where it is in this picture. Returns whether it has another body now. */
  put(matrix: THREE.Matrix4): boolean {
    const { now, was, size, made } = this;
    matrix.decompose(now.at, now.turn, size);
    const grows = [size.x / made.x, size.y / made.y, size.z / made.z].some((share) => !(Math.abs(share - 1) <= GROWS));
    if (grows) {
      made.copy(size);
      const pieces = this.pieces(size);
      this.body = bodyOf(pieces, CANNON.Body.KINEMATIC);
      this.own = boxOf(pieces);
    }
    if (!this.isKnown || now.at.distanceTo(was.at) > JUMPS) {
      was.at.copy(now.at);
      was.turn.copy(now.turn);
    }
    this.isKnown = true;
    this.box.copy(this.own).applyMatrix4(unscaled.compose(now.at, now.turn, ONE));
    this.goTo(0, 1, 1);
    return grows;
  }
  /** Where it is before the step that comes next: the `nth` of so many, each of them so many seconds long. */
  goTo(nth: number, steps: number, seconds: number): void {
    const { body, was, now } = this;
    const share = nth / steps;
    const [x, y, z] = way.copy(was.at).lerp(now.at, share).toArray();
    body.position.set(x, y, z);
    turn.copy(was.turn).slerp(now.turn, share);
    body.quaternion.set(turn.x, turn.y, turn.z, turn.w);
    way.copy(now.at).sub(was.at).divideScalar(steps * seconds).clampLength(0, PUSHES);
    body.velocity.set(way.x, way.y, way.z);
    turn.copy(was.turn).invert().premultiply(now.turn);
    if (turn.w < 0) turn.set(-turn.x, -turn.y, -turn.z, -turn.w);
    const far = 2 * Math.acos(Math.min(1, turn.w));
    way.set(turn.x, turn.y, turn.z);
    if (far > 1e-4) way.setLength(far / (steps * seconds)).clampLength(0, PUSHES * 2);
    else way.setScalar(0);
    body.angularVelocity.set(way.x, way.y, way.z);
    body.aabbNeedsUpdate = true;
  }
  /** The last step of a picture is over. */
  arrive(): void {
    this.was.at.copy(this.now.at);
    this.was.turn.copy(this.now.turn);
  }
  /** It is in nobody's way, so nobody asks where it is. */
  forget(): void {
    this.isKnown = false;
  }
}
const [unscaled, way, turn] = [new THREE.Matrix4(), new THREE.Vector3(), new THREE.Quaternion()];

interface Part {
  object: THREE.Object3D;
  moves: Moves;
}
/** Everything in a scene that has a body, read from what is drawn. Papers and flakes that are drawn by the hundred have none, and neither has what is written, or only shines. */
export class SolidScene {
  readonly group: THREE.Object3D;
  private made: readonly Part[] | null = null;
  private readonly unread: THREE.Mesh[] = [];
  constructor(group: THREE.Object3D) {
    this.group = group;
  }
  /** One shape further, ahead of time: all of them take longer than a picture. Returns whether there was one left. */
  readOn(): boolean {
    if (this.made) return false;
    if (!this.unread.length) this.unread.push(...meshesIn(this.group));
    const mesh = this.unread.pop();
    if (mesh) solidsOf(mesh.geometry);
    if (!this.unread.length) this.made = partsOf(this.group);
    return true;
  }
  get parts(): readonly Part[] {
    return (this.made ??= partsOf(this.group));
  }
}
const isStandard = (material: THREE.Material | THREE.Material[]): boolean => !Array.isArray(material) && material instanceof THREE.MeshStandardMaterial;
export function meshesIn(group: THREE.Object3D): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  group.traverse((node) => {
    if (node instanceof THREE.Mesh && !(node instanceof THREE.InstancedMesh) && isStandard(node.material) && !isLabel(node)) meshes.push(node);
  });
  return meshes;
}
/** What a thing was glued from stays together. */
function partsOf(group: THREE.Object3D): Part[] {
  const units = new Map<THREE.Object3D, THREE.Mesh[]>();
  for (const mesh of meshesIn(group)) {
    const unit = piecesOf(mesh.geometry) && mesh.parent && mesh.parent !== group && mesh.position.lengthSq() === 0 ? mesh.parent : mesh;
    units.set(unit, [...(units.get(unit) ?? []), mesh]);
  }
  const all = [...units].map(([object, meshes]) => ({ object, pieces: meshes.flatMap((mesh) => solidsOf(mesh.geometry).map((piece): SolidPiece => (isGlass(mesh.material) ? { ...piece, madeOf: "glass" } : piece))) }));
  const sizes = all.flatMap(({ pieces }) => pieces.map(sizeOf)).sort((one, other) => other - one);
  const least = sizes[MOST_BOXES] ?? 0;
  return all.flatMap(({ object, pieces }) => {
    const large = pieces.filter((piece) => sizeOf(piece) > least);
    return large.length ? [{ object, moves: new Moves((size) => large.map((piece) => scaled(piece, size, object))) }] : [];
  });
}
const isGlass = (material: THREE.Material | THREE.Material[]): boolean => !Array.isArray(material) && material.transparent;
const sizeOf = ({ half }: SolidPiece): number => half.x * half.y * half.z;
/** As large as it is drawn, and thick enough to stop a toy: the front of it stays where it is seen. */
function scaled({ half, at, turn, isBall, madeOf }: SolidPiece, size: THREE.Vector3, object: THREE.Object3D): Piece {
  const sides = half.clone();
  const middle = at.clone().multiply(size);
  const axis = new THREE.Vector3();
  for (const nth of [0, 1, 2]) sides.setComponent(nth, half.getComponent(nth) * axis.set(0, 0, 0).setComponent(nth, 1).applyQuaternion(turn).multiply(size).length());
  if (isBall) return { half: sides.setScalar((sides.x + sides.y + sides.z) / 3), at: middle, turn, isBall, madeOf };
  const own = object.getWorldQuaternion(new THREE.Quaternion());
  const place = object.getWorldPosition(new THREE.Vector3());
  for (const nth of [0, 1, 2]) {
    const missing = THINNEST / 2 - sides.getComponent(nth);
    if (missing <= 0) continue;
    axis.set(0, 0, 0).setComponent(nth, 1).applyQuaternion(turn);
    const faces = axis.clone().applyQuaternion(own);
    // Its back is under it, or away from the line.
    const isBack = Math.abs(faces.y) > 0.6 ? faces.y < 0 : faces.x * place.x > 0;
    middle.addScaledVector(axis, isBack ? missing : -missing);
    sides.setComponent(nth, THINNEST / 2);
  }
  return { half: sides, at: middle, turn, madeOf };
}
/** Whether something is drawn, with all that it is in. */
export function isSeen(object: THREE.Object3D | null): boolean {
  for (let node = object; node; node = node.parent) if (!node.visible) return false;
  return true;
}
