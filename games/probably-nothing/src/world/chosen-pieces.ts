import * as THREE from "three";
import { ChosenByEye } from "../engine/chosen-by-eye.ts";
import type { Model } from "./assets.ts";
import type { PackedKind } from "./packed-hall.ts";

// What a picture needs of the halls. They are packed (src/world/packed-hall.ts), and whatever may be in the picture is copied from there, piece by piece, by the
// spheres round it. The torch and the sun have copies of their own. A choice holds for a while, so it takes a little more than there is to see.

/** How far an eye may go, turn and zoom until something else is chosen, in metres and radians. */
const EYE_KEEPS = { moved: 0.12, turned: THREE.MathUtils.degToRad(0.8), opened: THREE.MathUtils.degToRad(0.3) };
/** The same for a lamp. */
const LAMP_KEEPS = { moved: 0.12, turned: 0.04 };
const CONE_WIDER = 0.05;
/** Metres. A little more than what anybody moves before it is chosen again. */
const FURTHER = 0.13;
/** What only stands there for a shadow is on a layer of its own, or it would be asked for in every picture. */
const ONLY_SHADOWS = 29;

/** By how much an edge of the view is further out than it is. The corners of a picture are away from the middle of its edges, and there an edge that turns moves less far. */
const widerFor = (angle: number, other: number): number => EYE_KEEPS.turned / Math.cos(Math.atan(Math.tan(other) * Math.cos(angle))) + EYE_KEEPS.opened;
/** What an eye sees, a little wider: whether a sphere touches it. */
class View {
  /** Four sides and the plane of the eye itself: three numbers for the way to the inside of each, and how far the eye is along it. */
  private readonly planes = new Float64Array(20);
  /** The matrix that the camera had when this was made. */
  private readonly from = new Float64Array(16);
  private across = 0;
  private up = 0;
  /** Whether it still does for this camera. */
  isGoodFor({ matrixWorld: { elements }, projectionMatrix }: THREE.Camera): boolean {
    const { from } = this;
    // The sum of these products is one more than twice the cosine of the angle between the two.
    let products = 0;
    for (let column = 0; column < 12; column += 4) for (let row = 0; row < 3; row++) products += elements[column + row]! * from[column + row]!;
    if ((products - 1) / 2 < Math.cos(EYE_KEEPS.turned)) return false;
    if (Math.hypot(elements[12]! - from[12]!, elements[13]! - from[13]!, elements[14]! - from[14]!) > EYE_KEEPS.moved) return false;
    return Math.abs(Math.atan(1 / projectionMatrix.elements[0]!) - this.across) <= EYE_KEEPS.opened && Math.abs(Math.atan(1 / projectionMatrix.elements[5]!) - this.up) <= EYE_KEEPS.opened;
  }
  look({ matrixWorld: { elements }, projectionMatrix }: THREE.Camera): void {
    this.from.set(elements);
    this.across = Math.atan(1 / projectionMatrix.elements[0]!);
    this.up = Math.atan(1 / projectionMatrix.elements[5]!);
    const across = Math.min(this.across + widerFor(this.across, this.up), Math.PI / 2), up = Math.min(this.up + widerFor(this.up, this.across), Math.PI / 2);
    this.side(0, -Math.cos(across), 0, -Math.sin(across));
    this.side(1, Math.cos(across), 0, -Math.sin(across));
    this.side(2, 0, -Math.cos(up), -Math.sin(up));
    this.side(3, 0, Math.cos(up), -Math.sin(up));
    this.side(4, 0, 0, -1);
  }
  private side(which: number, x: number, y: number, z: number): void {
    const { from: m, planes } = this, at = which * 4;
    planes[at] = m[0]! * x + m[4]! * y + m[8]! * z;
    planes[at + 1] = m[1]! * x + m[5]! * y + m[9]! * z;
    planes[at + 2] = m[2]! * x + m[6]! * y + m[10]! * z;
    planes[at + 3] = -(planes[at]! * m[12]! + planes[at + 1]! * m[13]! + planes[at + 2]! * m[14]!);
  }
  touches(x: number, y: number, z: number, radius: number): boolean {
    const { planes } = this;
    for (let i = 0; i < 20; i += 4) if (planes[i]! * x + planes[i + 1]! * y + planes[i + 2]! * z + planes[i + 3]! < -radius - FURTHER) return false;
    return true;
  }
}

/** Where light goes from a lamp: all round if `half`, the angle between its middle and its edge, is a half turn. */
export interface Cone {
  from: THREE.Vector3;
  way: THREE.Vector3;
  half: number;
  reach: number;
}
const touchesCone = ({ from, way, half, reach }: Cone, x: number, y: number, z: number, radius: number): boolean => {
  // Asked for every piece of every hall: a list of four would be thrown away each time.
  const dx = x - from.x;
  const dy = y - from.y;
  const dz = z - from.z;
  const most = radius + FURTHER;
  const square = dx * dx + dy * dy + dz * dz;
  if (square > (reach + most) ** 2) return false;
  if (half + CONE_WIDER >= Math.PI / 2) return true;
  const along = dx * way.x + dy * way.y + dz * way.z;
  return Math.sqrt(Math.max(0, square - along * along)) * Math.cos(half + CONE_WIDER) - along * Math.sin(half + CONE_WIDER) <= most;
};

/** Whether what was chosen for one of them doesn't do for the other. */
const hasMoved = (is: Cone, was: Cone): boolean => is.half !== was.half || is.reach !== was.reach || is.from.distanceTo(was.from) > LAMP_KEEPS.moved || (is.half < Math.PI && is.way.dot(was.way) < Math.cos(LAMP_KEEPS.turned));

type Lamp = THREE.SpotLight | THREE.PointLight;
/** Every lamp that throws shadows of the halls, the torch before all. */
class ShadowLamps {
  /** All that are ever in the scene: another lamp is another shader for everything, so they are all there from the start. */
  private lamps: readonly Lamp[] | null = null;
  private readonly now: Cone[] = [];
  /** What they were when something was chosen for them. */
  private readonly chosen: Cone[] = [];
  private lit = 0;
  private litThen = -1;

  find(scene: THREE.Object3D): void {
    const lamps: Lamp[] = [];
    scene.traverse((node) => {
      if (!(node instanceof THREE.SpotLight || node instanceof THREE.PointLight || node instanceof THREE.DirectionalLight)) return;
      node.shadow.camera.layers.enable(ONLY_SHADOWS);
      if (!(node instanceof THREE.DirectionalLight)) lamps.push(node);
    });
    this.lamps = lamps;
    for (const cones of [this.now, this.chosen]) while (cones.length < lamps.length) cones.push({ from: new THREE.Vector3(), way: new THREE.Vector3(), half: 0, reach: 0 });
  }
  get isKnown(): boolean {
    return this.lamps !== null;
  }
  /** The first `count` of them. */
  get cones(): readonly Cone[] {
    return this.chosen;
  }
  get count(): number {
    return this.lit;
  }
  /** Looks where they shine now. True if what was chosen for them does no longer. */
  haveMoved(): boolean {
    const { now, chosen } = this;
    this.lit = 0;
    for (const lamp of this.lamps!) {
      if (!lamp.castShadow || !lamp.visible) continue;
      const cone = now[this.lit++]!;
      cone.from.setFromMatrixPosition(lamp.matrixWorld);
      cone.reach = Math.min(lamp.distance || Infinity, lamp.shadow.camera.far);
      cone.half = lamp instanceof THREE.SpotLight ? lamp.angle : Math.PI;
      if (lamp instanceof THREE.SpotLight) cone.way.setFromMatrixPosition(lamp.target.matrixWorld).sub(cone.from).normalize();
    }
    if (this.lit !== this.litThen) return true;
    for (let i = 0; i < this.lit; i++) {
      const [is, was] = [now[i]!, chosen[i]!];
      if (hasMoved(is, was)) return true;
    }
    return false;
  }
  keep(): void {
    this.litThen = this.lit;
    for (let i = 0; i < this.lit; i++) {
      const [is, was] = [this.now[i]!, this.chosen[i]!];
      was.from.copy(is.from);
      was.way.copy(is.way);
      [was.half, was.reach] = [is.half, is.reach];
    }
  }
}

/** Numbers for so many of one kind, as the graphics card gets them. All parts of a model share them. */
class Copies {
  matrices!: THREE.InstancedBufferAttribute;
  colors: THREE.InstancedBufferAttribute | null = null;
  extras: THREE.InstancedBufferAttribute | null = null;
  count = 0;
  private room = 0;
  /** Which piece is where: see `PackedKind.firstNumber`. */
  private numbers = new Float64Array(0);
  /** All before this one are the same as in the last picture. */
  private same = 0;
  private readonly has: { colors: boolean; extras: number };
  constructor(has: { colors: boolean; extras: number }) {
    this.has = has;
  }
  /** True if the numbers are somewhere else now. What was in them is gone. */
  makeRoom(many: number): boolean {
    if (many <= this.room) return false;
    this.room = many;
    this.numbers = new Float64Array(many);
    const numbers = (each: number) => new THREE.InstancedBufferAttribute(new Float32Array(many * each), each).setUsage(THREE.DynamicDrawUsage);
    this.matrices = numbers(16);
    if (this.has.colors) this.colors = numbers(3);
    if (this.has.extras > 0) this.extras = numbers(this.has.extras);
    return true;
  }
  /** From here on they are chosen again. `isNew` if they may have another colour. */
  begin(isNew = false): void {
    this.count = 0;
    this.same = isNew ? 0 : Infinity;
  }
  take(packed: PackedKind, i: number): void {
    const to = this.count++, number = packed.firstNumber + i;
    if (this.numbers[to] === number && this.same > to) return;
    this.same = Math.min(this.same, to);
    this.numbers[to] = number;
    const { matrices, colors, extras, numbersOfExtra } = packed;
    const into = this.matrices.array;
    for (let j = 0; j < 16; j++) into[to * 16 + j] = matrices[i * 16 + j]!;
    if (this.colors) for (let j = 0; j < 3; j++) this.colors.array[to * 3 + j] = colors[i * 3 + j]!;
    if (this.extras) for (let j = 0; j < numbersOfExtra; j++) this.extras.array[to * numbersOfExtra + j] = extras[i * numbersOfExtra + j]!;
  }
  put(matrix: THREE.Matrix4, color: THREE.Color, extra: readonly number[]): void {
    const to = this.count++;
    this.numbers[to] = 0;
    matrix.toArray(this.matrices.array, to * 16);
    if (this.colors) color.toArray(this.colors.array, to * 3);
    if (this.extras) this.extras.set(extra, to * this.extras.itemSize);
  }
  /** Only what is another one than in the last picture, and nothing of what is behind them all. */
  send(): void {
    const from = Math.min(this.same, this.count);
    // One picture may ask twice before anything is drawn, and three forgets a range only once it has sent it.
    if (from < this.count) for (const attribute of [this.matrices, this.colors, this.extras]) if (attribute) sendSome(attribute, from, this.count);
  }
}
/** Has the graphics card sent what is in a list between these two places, along with whatever it still waits for. */
function sendSome(attribute: THREE.BufferAttribute, from: number, to: number): void {
  const { itemSize, updateRanges } = attribute;
  let start = from * itemSize, end = to * itemSize;
  for (const range of updateRanges) {
    start = Math.min(start, range.start);
    end = Math.max(end, range.start + range.count);
  }
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(start, end - start);
  attribute.needsUpdate = true;
}

/** What the eye gets of one kind. A ray meets all that stand in the halls, whether or not they are in the picture. */
export class ForTheEye extends THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material> {
  /** Null: whatever is drawn is all there is. */
  standing: readonly PackedKind[] | null = null;
  /** It reaches everywhere: who asks for one of these once would have to ask again after each choice. */
  override boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  override computeBoundingSphere(): void {}
  /** Whether any are in the halls. What isn't in the picture is only not drawn. */
  get isThere(): boolean {
    return this.standing ? this.standing.length > 0 : this.visible;
  }
  /** The group that they are in never moves, so a matrix that was packed is one of the straight line. */
  override raycast(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    if (!this.standing) return super.raycast(raycaster, hits);
    const { ray, far } = raycaster;
    one.geometry = this.geometry;
    one.material = this.material;
    if (!this.geometry.boundingSphere) this.geometry.computeBoundingSphere();
    let before = 0;
    for (const { matrices, count } of this.standing) {
      for (let i = 0; i < count; i++) {
        sphere.copy(this.geometry.boundingSphere!).applyMatrix4(one.matrixWorld.fromArray(matrices, i * 16));
        if (!ray.intersectsSphere(sphere) || sphere.center.distanceTo(ray.origin) - sphere.radius > far) continue;
        const from = hits.length;
        one.raycast(raycaster, hits);
        for (let hit = from; hit < hits.length; hit++) Object.assign(hits[hit]!, { object: this, instanceId: before + i });
      }
      before += count;
    }
  }
}
const one = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>();
one.matrixAutoUpdate = false;
const sphere = new THREE.Sphere();

/** All of one kind that a picture shows, with three copies of them: for the eye, for lamps and for the sun. */
export class ChosenPieces {
  readonly group = new THREE.Group();
  /** For the eye, one for each part of the model. */
  readonly meshes: readonly ForTheEye[];
  /** Metres that the air moves them. */
  readonly swing: number;
  private readonly forLamps: readonly THREE.InstancedMesh[] = [];
  private readonly forSun: readonly THREE.InstancedMesh[] = [];
  private readonly copies: Record<"eye" | "lamps" | "sun", Copies>;
  private readonly shape = new THREE.Box3();
  private readonly hasOwnShape: boolean;
  private readonly standing: PackedKind[] = [];
  /** How many of those, from the first on, a lamp and the sun reach. */
  private inLamplight = 0;
  private inSunlight = 0;

  /** `extra` is how many numbers each one hands its shader, as the attribute `aExtra`. If none, any are ignored. */
  constructor({ parts }: Pick<Model, "parts">, { shadow = true, takesShadow = true, extra = 0, swing = 0 }: { shadow?: boolean | "lamp"; takesShadow?: boolean; extra?: number; swing?: number } = {}) {
    this.swing = swing;
    this.hasOwnShape = extra > 0;
    this.copies = { eye: new Copies({ colors: true, extras: extra }), lamps: new Copies({ colors: false, extras: 0 }), sun: new Copies({ colors: false, extras: 0 }) };
    // A geometry holds the extra numbers of whoever draws it, so nobody can share one.
    const shapes = parts.map(({ geometry, material }) => ({ geometry: extra ? geometry.clone() : geometry, material }));
    for (const { geometry } of parts) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      this.shape.union(geometry.boundingBox!);
    }
    const forShadows = (isFor: (camera: THREE.Camera) => boolean, copies: Copies) => shapes.map(({ geometry, material }) => {
      const mesh = new THREE.InstancedMesh(geometry, material, 0);
      mesh.castShadow = true;
      mesh.layers.set(ONLY_SHADOWS);
      // Whoever asks what stands in the halls is told once.
      mesh.onBeforeShadow = (_renderer, _object, _camera, light) => void (mesh.count = isFor(light) ? copies.count : 0);
      mesh.onAfterShadow = () => void (mesh.count = 0);
      return mesh;
    });
    this.meshes = shapes.map(({ geometry, material }) => new ForTheEye(geometry, material, 0));
    if (shadow) this.forLamps = forShadows((light) => light instanceof THREE.PerspectiveCamera, this.copies.lamps);
    if (shadow === true) this.forSun = forShadows((light) => light instanceof THREE.OrthographicCamera, this.copies.sun);
    for (const mesh of this.meshes) mesh.receiveShadow = takesShadow;
    for (const mesh of [...this.meshes, ...this.forLamps, ...this.forSun]) {
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    this.makeRoom(1, 1, 1);
  }
  /** From far away it is this that is drawn, which may have sharper corners. */
  standsFor({ shape }: ChosenPieces): void {
    this.shape.union(shape);
  }
  /** For so many at most. More make room by themselves, but a picture has to wait for that. */
  makeRoom(eye: number, lamps: number, sun: number): void {
    const { copies } = this;
    if (copies.eye.makeRoom(eye)) {
      for (const mesh of this.meshes) {
        mesh.instanceMatrix = copies.eye.matrices;
        if (copies.eye.extras) mesh.geometry.setAttribute("aExtra", copies.eye.extras);
      }
      // A shadow has no colour, but what is drawn without one is another shader, for each material that there is.
      for (const mesh of [...this.meshes, ...this.forLamps, ...this.forSun]) mesh.instanceColor = copies.eye.colors;
    }
    if (this.forLamps.length > 0 && copies.lamps.makeRoom(lamps)) for (const mesh of this.forLamps) mesh.instanceMatrix = copies.lamps.matrices;
    if (this.forSun.length > 0 && copies.sun.makeRoom(sun)) for (const mesh of this.forSun) mesh.instanceMatrix = copies.sun.matrices;
  }

  /** From here on it is said again what stands in the halls that can be seen. */
  begin(): void {
    this.standing.length = this.inLamplight = this.inSunlight = 0;
  }
  /** Those that a lamp reaches come first, and then those that only the sun does. */
  add(packed: PackedKind, isIn: { lamplight: boolean; sunlight: boolean }): void {
    packed.measure(this.shape, this.swing);
    this.standing.push(packed);
    if (isIn.lamplight) this.inLamplight = this.standing.length;
    if (isIn.sunlight) this.inSunlight = this.standing.length;
  }
  end(): void {
    const { standing, inLamplight, inSunlight } = this;
    let [eye, lamps, sun] = [0, 0, 0];
    for (let i = 0; i < standing.length; i++) {
      const { count } = standing[i]!;
      eye += count;
      if (i < inLamplight) lamps += count;
      if (i < inSunlight) sun += count;
    }
    this.makeRoom(eye, lamps, sun);
    for (const mesh of this.meshes) mesh.standing = standing;
  }

  /** Null takes everything. */
  chooseForEye(view: View | null, isNew = false): void {
    const { eye } = this.copies;
    eye.begin(isNew);
    for (const packed of this.standing) {
      const { count } = packed, spheres = packed.spheres!, each = spheres.length / count;
      for (let i = 0; i < count; i++) {
        let isSeen = view === null;
        for (let at = i * each; at < (i + 1) * each && !isSeen; at += 4) isSeen = view!.touches(spheres[at]!, spheres[at + 1]!, spheres[at + 2]!, spheres[at + 3]!);
        if (isSeen) eye.take(packed, i);
      }
    }
    this.show(eye, this.meshes, eye.count);
  }
  /** What stands where light from one of these lamps goes. Null takes everything that is near enough for a lamp. */
  chooseForLamps(cones: readonly Cone[] | null, count: number): void {
    if (this.forLamps.length > 0) this.chooseForShadow(this.copies.lamps, this.forLamps, this.inLamplight, cones, count);
  }
  chooseForSun(cone: Cone | null): void {
    if (this.forSun.length > 0) this.chooseForShadow(this.copies.sun, this.forSun, this.inSunlight, cone && [cone], 1);
  }
  private chooseForShadow(copies: Copies, meshes: readonly THREE.InstancedMesh[], near: number, cones: readonly Cone[] | null, count: number): void {
    copies.begin();
    for (let place = 0; place < near; place++) {
      const packed = this.standing[place]!, spheres = packed.spheres!, each = spheres.length / packed.count;
      for (let i = 0; i < packed.count; i++) {
        let isLit = cones === null;
        for (let cone = 0; cone < count && !isLit; cone++) for (let at = i * each; at < (i + 1) * each && !isLit; at += 4) isLit = touchesCone(cones![cone]!, spheres[at]!, spheres[at + 1]!, spheres[at + 2]!, spheres[at + 3]!);
        if (isLit) copies.take(packed, i);
      }
    }
    this.show(copies, meshes, 0);
  }
  private show(copies: Copies, meshes: readonly THREE.InstancedMesh[], count: number): void {
    copies.send();
    for (const mesh of meshes) {
      mesh.count = count;
      mesh.visible = copies.count > 0;
    }
  }

  // ---- While the halls come down: every piece is somewhere else in every picture, and nobody chooses ----

  beginFalling(): void {
    for (const copies of Object.values(this.copies)) copies.begin(true);
    for (const mesh of this.meshes) mesh.standing = null;
  }
  put(matrix: THREE.Matrix4, color: THREE.Color, extra: readonly number[], isIn: { lamplight: boolean; sunlight: boolean }): void {
    this.copies.eye.put(matrix, color, extra);
    if (isIn.lamplight && this.forLamps.length > 0) this.copies.lamps.put(matrix, color, extra);
    if (isIn.sunlight && this.forSun.length > 0) this.copies.sun.put(matrix, color, extra);
  }
  endFalling(): void {
    const { eye, lamps, sun } = this.copies;
    this.show(eye, this.meshes, eye.count);
    this.show(lamps, this.forLamps, 0);
    this.show(sun, this.forSun, 0);
  }

  /** What is painted before what: see src/world/paint-order.ts. */
  set paintedAt(order: number) {
    for (const mesh of this.meshes) mesh.renderOrder = order;
  }
  dispose(): void {
    for (const mesh of [...this.meshes, ...this.forLamps, ...this.forSun]) {
      mesh.dispose();
      if (this.hasOwnShape) mesh.geometry.dispose();
    }
  }
}

/** All kinds of pieces together, and when it is time to choose among them again. */
export class PiecesInSight extends ChosenByEye {
  /** Those that shine or move by themselves are chosen for every picture. */
  private readonly lively = new Set<ChosenPieces>();
  private readonly all: ChosenPieces[] = [];
  private readonly view = new View();
  private readonly lamps = new ShadowLamps();
  /** Other things stand in the halls since something was chosen. */
  private isStale = true;
  /** What the sun shines on waits for the next picture. It is three halls away, and nobody can tell which picture it came with, but both at once would be twice as much to send. */
  private isSunStale = true;
  private inSun: Cone | null = null;
  /** Of these only one has been moved. */
  private readonly movedOnes = new Set<ChosenPieces>();
  /** Nobody has looked yet, or whoever did was only getting ready: then everything is there. */
  private hasEye = false;
  /** Every piece has been put somewhere by hand, and there is nothing to choose. */
  isFalling = false;

  include(pieces: ChosenPieces, isLively = false): void {
    this.all.push(pieces);
    if (isLively) this.lively.add(pieces);
    this.add(pieces.group);
  }
  /** What stands in the halls has been told anew. */
  changed(): void {
    [this.isStale, this.isSunStale, this.isFalling] = [true, true, false];
    // Whoever looks chooses right before the picture.
    if (!this.hasEye) this.takeAll();
  }
  /** One of these has been put somewhere else. */
  moved(pieces: ChosenPieces): void {
    this.movedOnes.add(pieces);
    if (!this.hasEye) pieces.chooseForEye(null);
  }
  /** Lights have another strength. */
  shone(): void {
    if (!this.hasEye) for (const pieces of this.lively) pieces.chooseForEye(null, true);
  }
  override update(camera: THREE.Camera): void {
    if (this.isFalling) return;
    const { view, lamps, movedOnes, lively, all } = this;
    if (!lamps.isKnown) this.findLamps();
    const isAnotherView = !this.hasEye || this.isStale || !view.isGoodFor(camera);
    if (isAnotherView) view.look(camera);
    for (const pieces of all) if (isAnotherView || lively.has(pieces) || movedOnes.has(pieces)) pieces.chooseForEye(view, lively.has(pieces));
    if (lamps.haveMoved() || this.isStale) {
      lamps.keep();
      for (const pieces of all) pieces.chooseForLamps(lamps.cones, lamps.count);
    } else for (const pieces of movedOnes) pieces.chooseForLamps(lamps.cones, lamps.count);
    for (const pieces of this.isSunStale && (!this.isStale || !this.hasEye) ? all : movedOnes) pieces.chooseForSun(this.inSun);
    movedOnes.clear();
    [this.hasEye, this.isStale, this.isSunStale] = [true, false, this.isStale && this.hasEye];
  }
  /** Has only what touches this throw a shadow in the sun, until something else is said. Null: whole halls, as far as the sun is looked after. A cone that has hardly moved is still the same. */
  chosenFor(cone: Cone | null): void {
    const { inSun } = this;
    if (cone === null ? inSun === null : inSun && !hasMoved(cone, inSun)) return;
    this.inSun = cone && { ...cone, from: cone.from.clone(), way: cone.way.clone() };
    this.isSunStale = true;
  }
  override showAll(): void {
    this.findLamps();
    this.hasEye = false;
    this.isStale = this.isSunStale = true;
    if (!this.isFalling) this.takeAll();
  }
  private takeAll(): void {
    for (const pieces of this.all) {
      pieces.chooseForEye(null, this.lively.has(pieces));
      pieces.chooseForLamps(null, 0);
      pieces.chooseForSun(this.inSun);
    }
  }
  private findLamps(): void {
    let scene: THREE.Object3D = this;
    while (scene.parent) scene = scene.parent;
    this.lamps.find(scene);
  }
}
