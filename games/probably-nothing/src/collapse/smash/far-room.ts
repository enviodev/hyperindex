import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { line } from "../../world/line.ts";

// Where all of this stands: the floor of a child's room, a long way down there and full of golden dust.
// It is only shadows in one colour, but a bear as tall as a church says how small the railway is.

/** How far away its walls are, and how far below the rails its floor is, in metres. */
const WALL = 58;
const FLOOR = -0.4;
/** Metres: how much of the line behind the driver counts, and how often its height is looked up. */
const [BEHIND, LOOKS_EVERY] = [12, 2];
/** Shares of the colour of the dust: what is nearer is darker. */
const TONES = { floor: 0.83, gap: 0.68, skirting: 0.87, line: 0.72, star: 1.07, bear: 0.7, face: 0.52, muzzle: 0.79, chair: 0.62 };

type Spot = readonly [x: number, y: number];
function toned(geometry: THREE.BufferGeometry, tone: number): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  return flat.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(flat.getAttribute("position").count * 3).fill(tone), 3));
}
const round = ([x, y]: Spot, wide: number, high: number, tone: number, before = 0, lean = 0) => toned(new THREE.CircleGeometry(1, 28).scale(wide, high, 1).rotateZ(lean).translate(x, y, before), tone);
const post = ([x, y]: Spot, [toX, toY]: Spot, thick: number, tone: number, before = 0) =>
  toned(new THREE.PlaneGeometry(thick, Math.hypot(toX - x, toY - y)).rotateZ(Math.atan2(x - toX, toY - y)).translate((x + toX) / 2, (y + toY) / 2, before), tone);

/** It sits against the wall, as it has for years. One ear is not what it was. */
const bear = () => [
  round([0, 6.2], 6, 6.6, TONES.bear), round([0, 15.4], 5, 4.5, TONES.bear), round([-3.9, 19.2], 1.8, 1.8, TONES.bear), round([4.4, 18.7], 1.9, 1.35, TONES.bear, 0, -0.7),
  round([-6.6, 7.6], 1.8, 4, TONES.bear, 0, -0.5), round([6.6, 7.6], 1.8, 4, TONES.bear, 0, 0.5), round([-5, 1.9], 2.5, 3, TONES.bear, 0.2, 0.2), round([5, 1.9], 2.5, 3, TONES.bear, 0.2, -0.2),
  round([-5, 1.9], 1.4, 1.8, TONES.muzzle, 0.4, 0.2), round([5, 1.9], 1.4, 1.8, TONES.muzzle, 0.4, -0.2), round([0, 14.1], 2.2, 1.7, TONES.muzzle, 0.4),
  round([0, 14.9], 0.8, 0.55, TONES.face, 0.6), round([-1.9, 16.4], 0.45, 0.55, TONES.face, 0.6), round([1.9, 16.4], 0.45, 0.55, TONES.face, 0.6),
];
const chair = () => [
  post([-5, 0], [-4.6, 11], 1.3, TONES.chair), post([5, 0], [4.6, 11], 1.3, TONES.chair), post([-4.3, 11], [-4.8, 27], 1.2, TONES.chair), post([4.3, 11], [4.8, 27], 1.2, TONES.chair),
  post([-5.8, 11.4], [5.8, 11.4], 1.7, TONES.chair), post([-5.2, 25], [5.2, 25], 3.2, TONES.chair), post([-4.6, 18.5], [4.6, 18.5], 2, TONES.chair), post([-4.8, 4.5], [4.8, 4.5], 0.8, TONES.chair),
];
function star([x, y]: Spot, size: number): THREE.BufferGeometry {
  const points = Array.from({ length: 10 }, (_, i) => new THREE.Vector2(Math.sin((i / 5) * Math.PI), Math.cos((i / 5) * Math.PI)).multiplyScalar(i % 2 ? size * 0.5 : size));
  return toned(new THREE.ShapeGeometry(new THREE.Shape(points)).rotateZ(x).translate(x, y, 0), TONES.star);
}
const placed = (parts: THREE.BufferGeometry[], x: number, z: number, turn = 0) => parts.map((part) => part.rotateY(turn).translate(x, FLOOR, -z));

/** One mesh, that is shown once nothing stands before it any more. It has no light and takes no fog: it is what the fog looks like. */
export class FarRoom {
  readonly object: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  constructor() {
    const boards = Array.from({ length: 17 }, (_, i) => toned(new THREE.PlaneGeometry(0.22, WALL * 2).rotateX(-Math.PI / 2).translate((i - 8) * 7 + 2.6, FLOOR + 0.12, 0), TONES.gap));
    const walls = [0, 1, 2, 3].flatMap((side) => [
      toned(new THREE.PlaneGeometry(WALL * 2, 4.6).translate(0, 2.3 + FLOOR, -WALL).rotateY((side * Math.PI) / 2), TONES.skirting),
      toned(new THREE.PlaneGeometry(WALL * 2, 0.35).translate(0, 4.6 + FLOOR, -WALL + 0.2).rotateY((side * Math.PI) / 2), TONES.line),
    ]);
    const stars = ([[-44, 15], [-33, 30], [-9, 12], [-4, 28], [9, 17], [37, 15], [44, 31], [-50, 40]] as const).map((at) => star(at, 1.5).translate(0, 0, -WALL + 0.2));
    const shape = mergeGeometries([toned(new THREE.PlaneGeometry(WALL * 2, WALL * 2).rotateX(-Math.PI / 2).translate(0, FLOOR, 0), TONES.floor), ...boards, ...walls, ...stars, ...placed(bear(), -23, 50, 0.3), ...placed(chair(), 25, 47, -0.35)])!;
    this.object = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
    this.object.visible = false;
    // Its corners are so far away that the line would lift some of them, and the floor with them: over the rails.
    this.object.userData["unbent"] = true;
  }
  /** Round whatever stands at `z` on the line, level, and no higher anywhere than the lowest of the rails. */
  placeAt(z: number, above: number): void {
    const { position, turn } = line.at(z);
    const rails = Array.from({ length: Math.ceil((WALL + BEHIND) / LOOKS_EVERY) + 1 }, (_, i) => line.at(z + BEHIND - i * LOOKS_EVERY).position.y);
    this.object.position.set(position.x, Math.min(...rails) - above, position.z);
    this.object.rotation.y = new THREE.Euler().setFromQuaternion(turn, "YXZ").y;
  }
  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    this.object.material.dispose();
  }
}
