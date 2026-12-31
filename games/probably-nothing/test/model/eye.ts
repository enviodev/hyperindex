import * as THREE from "three";
import { line } from "../../src/world/line.ts";
import { paperOf } from "./papers.ts";
import type { Lettering, Paper } from "./recording-canvas.ts";

/** What is at one pixel: the nearest solid thing. */
export interface Seen {
  mesh: THREE.Mesh;
  /** Which one of many it is, or 0. */
  instance: number;
  triangle: number;
  metres: number;
}
/** Words, where somebody sees them. */
export interface SeenLettering extends Lettering {
  mesh: THREE.Mesh;
  /** Pixels of the picture, from its top left corner. */
  at: { x: number; y: number };
  /** How high the letters are in the picture. */
  high: number;
  metres: number;
  /** 0 to 1 of five places along them: how much of them nothing hides, and the picture doesn't cut off. */
  share: number;
  /** The cosine of the angle between the eye and what they are written on: 1 is straight on, and less than 0 is from behind. */
  facing: number;
}

const FRAMES_A_METRE = 20;
const FRAMES_FROM = -640;
const FRAMES_TO = 40;
/** Nearer than this, seen from the eye, a pixel of lettering counts as on its own paper. */
const ON_PAPER = 0.03;

/** Where a slice across the straight line goes in the world, for every five centimetres of it: twelve numbers each. */
function bends(): Float64Array | null {
  if (!line.on) return null;
  const table = new Float64Array((FRAMES_TO - FRAMES_FROM) * FRAMES_A_METRE * 12);
  const matrix = new THREE.Matrix4();
  for (let i = 0; i * 12 < table.length; i++) {
    const { elements } = line.frame(FRAMES_FROM + i / FRAMES_A_METRE, matrix);
    for (let column = 0; column < 4; column++) for (let row = 0; row < 3; row++) table[i * 12 + column * 3 + row] = elements[column * 4 + row]!;
  }
  return table;
}

/** What something is, by the names of all that it is a part of. */
export function nameOf(object: THREE.Object3D): string {
  const names: string[] = [];
  for (let at: THREE.Object3D | null = object; at; at = at.parent) if (at.name) names.push(at.name);
  const { geometry } = object as Partial<THREE.Mesh>;
  return names.join(" of ") || (geometry ? `without a name (${geometry.type}, ${geometry.getAttribute("position")?.count ?? 0} points)` : "without a name");
}
/** It hides what is behind it. */
export const isSolid = (material: THREE.Material): boolean => material.visible && !(material instanceof THREE.ShaderMaterial) && (!material.transparent || material.alphaTest > 0) && material.colorWrite;

/** The meshes that are shown, and whether each of them follows the line. */
export function* shownMeshes(root: THREE.Object3D, isBent = true): Generator<{ mesh: THREE.Mesh; isBent: boolean }> {
  if (!root.visible) return;
  const follows = isBent && !root.userData["unbent"];
  if (root instanceof THREE.Mesh) yield { mesh: root, isBent: follows };
  for (const child of root.children) yield* shownMeshes(child, follows);
}

/** A picture worked out here, without any light: for every pixel the solid thing that is nearest. What is see-through, and what a shader draws by itself, isn't in it. */
export class Picture {
  readonly width: number;
  readonly height: number;
  readonly meshes: THREE.Mesh[] = [];
  private readonly bent: boolean[] = [];
  private readonly camera: THREE.PerspectiveCamera;
  /** One over the metres straight ahead, 0 where there is nothing. */
  private readonly nearness: Float32Array;
  private readonly whose: Int32Array;
  private readonly which: Int32Array;
  private readonly triangles: Int32Array;
  private readonly bendTable = bends();
  private readonly toView = new THREE.Matrix4();
  private readonly focal: { x: number; y: number };

  constructor(scene: THREE.Object3D, camera: THREE.PerspectiveCamera, { height = 180, ignores }: { height?: number; ignores?: (mesh: THREE.Mesh) => boolean } = {}) {
    this.camera = camera.clone();
    this.height = height;
    this.width = Math.round(height * camera.aspect);
    const pixels = this.width * this.height;
    [this.nearness, this.whose, this.which, this.triangles] = [new Float32Array(pixels), new Int32Array(pixels).fill(-1), new Int32Array(pixels), new Int32Array(pixels)];
    camera.updateMatrixWorld();
    this.camera.matrixWorld.copy(camera.matrixWorld);
    this.toView.copy(camera.matrixWorld).invert();
    const { elements } = camera.projectionMatrix;
    this.focal = { x: (elements[0]! * this.width) / 2, y: (elements[5]! * this.height) / 2 };
    for (const { mesh, isBent } of shownMeshes(scene)) {
      if (ignores?.(mesh) || ![mesh.material].flat().some(isSolid)) continue;
      this.meshes.push(mesh);
      this.bent.push(isBent);
      this.draw(mesh, this.meshes.length - 1, isBent);
    }
  }

  at(x: number, y: number): Seen | null {
    const [column, row] = [Math.floor(x), Math.floor(y)];
    if (column < 0 || row < 0 || column >= this.width || row >= this.height) return null;
    const pixel = row * this.width + column;
    const mesh = this.meshes[this.whose[pixel]!];
    return mesh ? { mesh, instance: this.which[pixel]!, triangle: this.triangles[pixel]!, metres: 1 / this.nearness[pixel]! } : null;
  }
  /** Every pixel, from the top left corner. */
  *pixels(): Generator<{ x: number; y: number; seen: Seen | null }> {
    for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) yield { x, y, seen: this.at(x, y) };
  }
  /** How much of the picture is taken by what fits, 0 to 1. */
  shareOf(fits: (mesh: THREE.Mesh, instance: number) => boolean): number {
    let count = 0;
    for (let pixel = 0; pixel < this.whose.length; pixel++) if (this.whose[pixel]! >= 0 && fits(this.meshes[this.whose[pixel]!]!, this.which[pixel]!)) count++;
    return count / this.whose.length;
  }
  /** Pixels of each mesh, for those that are seen at all. */
  get counts(): Map<THREE.Mesh, number> {
    const counts = new Map<THREE.Mesh, number>();
    for (const whose of this.whose) if (whose >= 0) counts.set(this.meshes[whose]!, (counts.get(this.meshes[whose]!) ?? 0) + 1);
    return counts;
  }
  /** Where a point of the straight line is in the picture. Null for what is behind the eye. */
  spotOf(point: THREE.Vector3, isBent = true): { x: number; y: number; metres: number } | null {
    const seen = (isBent ? line.toWorld(point, new THREE.Vector3()) : point.clone()).applyMatrix4(this.toView);
    if (seen.z > -this.camera.near) return null;
    return { x: this.width / 2 + (seen.x / -seen.z) * this.focal.x, y: this.height / 2 - (seen.y / -seen.z) * this.focal.y, metres: -seen.z };
  }
  /** Whether nothing solid is in front of a point of the straight line. */
  sees(point: THREE.Vector3, slack = ON_PAPER, isBent = true): boolean {
    const spot = this.spotOf(point, isBent);
    if (!spot || spot.x < 0 || spot.y < 0 || spot.x >= this.width || spot.y >= this.height) return false;
    const seen = this.at(spot.x, spot.y);
    return !seen || seen.metres > spot.metres - slack - spot.metres * 0.01;
  }

  /** Everything written on a canvas that is on something in the picture. */
  get letterings(): SeenLettering[] {
    return this.meshes.flatMap((mesh, index) => {
      const { map } = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
      const paper = paperOf(map?.image);
      if (!paper || paper.letterings.length === 0 || mesh instanceof THREE.InstancedMesh || !mesh.geometry.getAttribute("uv")) return [];
      return paper.letterings.flatMap((words) => this.lettering(mesh, this.bent[index]!, map!, paper, words));
    });
  }
  private lettering(mesh: THREE.Mesh, isBent: boolean, map: THREE.Texture, paper: Paper, words: Lettering): SeenLettering[] {
    map.updateMatrix();
    const back = map.matrix.clone().invert();
    const place = (x: number, y: number) => {
      const uv = new THREE.Vector2(x / paper.width, map.flipY ? 1 - y / paper.height : y / paper.height).applyMatrix3(back);
      return onSurface(mesh, uv.x, uv.y);
    };
    const [along, up] = [{ x: Math.cos(words.turned), y: Math.sin(words.turned) }, { x: Math.sin(words.turned), y: -Math.cos(words.turned) }];
    const middle = place(words.x, words.y), top = place(words.x + (up.x * words.pixels) / 2, words.y + (up.y * words.pixels) / 2);
    if (!middle) return [];
    const spot = this.spotOf(middle.at, isBent), above = top && this.spotOf(top.at, isBent);
    if (!spot) return [];
    const isSeen = [-0.45, -0.22, 0, 0.22, 0.45].filter((share) => {
      const part = place(words.x + along.x * words.width * share, words.y + along.y * words.width * share);
      return part !== null && this.sees(part.at, ON_PAPER, isBent);
    });
    const { at, normal } = middle;
    const world = isBent ? line.toWorld(at, new THREE.Vector3()) : at.clone();
    const outward = isBent ? normal.clone().applyQuaternion(line.at(at.z).turn) : normal;
    const facing = new THREE.Vector3().setFromMatrixPosition(this.camera.matrixWorld).sub(world).normalize().dot(outward);
    return [{ ...words, mesh, at: { x: spot.x, y: spot.y }, high: above ? 2 * Math.hypot(above.x - spot.x, above.y - spot.y) : 0, metres: spot.metres, share: isSeen.length / 5, facing }];
  }

  private draw(mesh: THREE.Mesh, whose: number, isBent: boolean): void {
    const { geometry } = mesh;
    const position = geometry.getAttribute("position");
    if (!position) return;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    const material = [mesh.material].flat()[0]!;
    const index = geometry.index?.array;
    const corners = Math.min(index?.length ?? position.count, geometry.drawRange.start + geometry.drawRange.count);
    const views = new Float64Array(position.count * 3);
    const matrix = new THREE.Matrix4();
    const many = mesh instanceof THREE.InstancedMesh ? mesh.count : 1;
    const bend = isBent ? this.bendTable : null;
    const [view, sphere] = [this.toView.elements, new THREE.Sphere()];
    const wide = Math.hypot(this.width / 2 / this.focal.x, 1), high = Math.hypot(this.height / 2 / this.focal.y, 1);
    for (let instance = 0; instance < many; instance++) {
      if (mesh instanceof THREE.InstancedMesh) matrix.fromArray(mesh.instanceMatrix.array, instance * 16).premultiply(mesh.matrixWorld);
      else matrix.copy(mesh.matrixWorld);
      // What can't be in the picture isn't worked out. Something this long has bent away from its own middle.
      sphere.copy(geometry.boundingSphere!).applyMatrix4(matrix);
      if (!(sphere.radius > 0)) continue;
      if (sphere.radius < 9) {
        const middle = (bend ? line.toWorld(sphere.center, sphere.center) : sphere.center).applyMatrix4(this.toView);
        const radius = sphere.radius * 1.15;
        if (middle.z > radius || Math.abs(middle.x) * this.focal.x > (-middle.z * this.width) / 2 + radius * wide * this.focal.x || Math.abs(middle.y) * this.focal.y > (-middle.z * this.height) / 2 + radius * high * this.focal.y) continue;
      }
      const m = matrix.elements;
      for (let i = 0; i < position.count; i++) {
        const [px, py, pz] = [position.getX(i), position.getY(i), position.getZ(i)];
        let x = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!, y = m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!, z = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
        if (bend) {
          const slice = Math.min(bend.length / 12 - 1, Math.max(0, Math.round((z - FRAMES_FROM) * FRAMES_A_METRE)));
          const rest = z - (FRAMES_FROM + slice / FRAMES_A_METRE), f = slice * 12;
          [x, y, z] = [bend[f]! * x + bend[f + 3]! * y + bend[f + 6]! * rest + bend[f + 9]!, bend[f + 1]! * x + bend[f + 4]! * y + bend[f + 7]! * rest + bend[f + 10]!, bend[f + 2]! * x + bend[f + 5]! * y + bend[f + 8]! * rest + bend[f + 11]!];
        }
        views[i * 3] = view[0]! * x + view[4]! * y + view[8]! * z + view[12]!;
        views[i * 3 + 1] = view[1]! * x + view[5]! * y + view[9]! * z + view[13]!;
        views[i * 3 + 2] = view[2]! * x + view[6]! * y + view[10]! * z + view[14]!;
      }
      // Turned inside out by its scale, its faces are the other way round.
      const side = material.side === THREE.DoubleSide ? 0 : (material.side === THREE.BackSide ? -1 : 1) * Math.sign(matrix.determinant());
      for (let corner = geometry.drawRange.start; corner + 2 < corners; corner += 3) {
        const [a, b, c] = index ? [index[corner]! * 3, index[corner + 1]! * 3, index[corner + 2]! * 3] : [corner * 3, corner * 3 + 3, corner * 3 + 6];
        this.triangle([views[a]!, views[a + 1]!, views[a + 2]!], [views[b]!, views[b + 1]!, views[b + 2]!], [views[c]!, views[c + 1]!, views[c + 2]!], { side, whose, instance, triangle: corner / 3 });
      }
    }
  }
  /** Corners as the eye has them: metres to the right, up and back. */
  private triangle(a: Corner, b: Corner, c: Corner, by: { side: number; whose: number; instance: number; triangle: number }): void {
    const limit = -this.camera.near;
    const [isA, isB, isC] = [a[2] < limit, b[2] < limit, c[2] < limit];
    if (isA && isB && isC) return this.fill(a, b, c, by);
    if (!isA && !isB && !isC) return;
    const kept: Corner[] = [];
    for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
      if (from[2] < limit) kept.push(from);
      if (from[2] < limit !== to[2] < limit) {
        const t = (limit - from[2]) / (to[2] - from[2]);
        kept.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, limit]);
      }
    }
    this.fill(kept[0]!, kept[1]!, kept[2]!, by);
    if (kept[3]) this.fill(kept[0]!, kept[2]!, kept[3], by);
  }
  private fill(a: Corner, b: Corner, c: Corner, { side, whose, instance, triangle }: { side: number; whose: number; instance: number; triangle: number }): void {
    const { width, height, focal, nearness } = this;
    const [an, bn, cn] = [-1 / a[2], -1 / b[2], -1 / c[2]];
    const ax = width / 2 + a[0] * an * focal.x, ay = height / 2 - a[1] * an * focal.y;
    const bx = width / 2 + b[0] * bn * focal.x, by = height / 2 - b[1] * bn * focal.y;
    const cx = width / 2 + c[0] * cn * focal.x, cy = height / 2 - c[1] * cn * focal.y;
    // The picture's y goes down, so what faces the eye comes out as less than nothing.
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area === 0 || (side !== 0 && area * side > 0)) return;
    const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), right = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5)), bottom = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    for (let row = top; row <= bottom; row++) {
      const y = row + 0.5;
      for (let column = left; column <= right; column++) {
        const x = column + 0.5;
        const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area, wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area, wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const near = wa * an + wb * bn + wc * cn, pixel = row * width + column;
        if (near <= nearness[pixel]!) continue;
        nearness[pixel] = near;
        this.whose[pixel] = whose;
        this.which[pixel] = instance;
        this.triangles[pixel] = triangle;
      }
    }
  }
}
type Corner = readonly [x: number, y: number, z: number];

/** Where a spot of its picture is on a thing, and which way that part of it faces, in the space that its scene is in. Null if that part of the picture isn't on it. */
export function onSurface({ geometry, matrixWorld }: THREE.Mesh, u: number, v: number): { at: THREE.Vector3; normal: THREE.Vector3 } | null {
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  const corners = geometry.index?.count ?? position.count;
  const [point, share] = [new THREE.Vector3(u, v, 0), new THREE.Vector3()];
  for (let i = 0; i < corners; i += 3) {
    const [a, b, c] = [0, 1, 2].map((corner) => geometry.index?.getX(i + corner) ?? i + corner) as [number, number, number];
    const flat = [a, b, c].map((corner) => new THREE.Vector3(uv.getX(corner), uv.getY(corner), 0)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    if (!THREE.Triangle.getBarycoord(point, ...flat, share) || Math.min(share.x, share.y, share.z) < -1e-6) continue;
    const triangle = new THREE.Triangle(...([a, b, c].map((corner) => new THREE.Vector3().fromBufferAttribute(position, corner).applyMatrix4(matrixWorld)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3]));
    return { at: new THREE.Vector3().addScaledVector(triangle.a, share.x).addScaledVector(triangle.b, share.y).addScaledVector(triangle.c, share.z), normal: triangle.getNormal(new THREE.Vector3()) };
  }
  return null;
}
