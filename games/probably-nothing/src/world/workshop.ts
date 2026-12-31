import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Random } from "../engine/math.ts";
import { plateTexture, type PlateLook, type TextLine } from "../engine/text.ts";
import { drawnSurface } from "./drawn-surfaces.ts";
import { litByHalls } from "./hall-light.ts";
import { PALE_EDGES, patch, readable, softened, toyMaterial, type MaterialId } from "./toys.ts";
import { metreUv, roundedCorners, withConstant } from "./toy-shapes.ts";

// Where the wagon and the machines are made. Whatever moves as one is glued into one mesh for each
// material it has, so a machine of eighty pieces is drawn in a few calls.

export const PAINT = { red: "#c93c2c", orange: "#e27a34", yellow: "#efb52f", green: "#57995a", teal: "#2f8a8c", blue: "#4a82bd", navy: "#4a66b0", pink: "#e79aa2", cream: "#f3e2bf" } as const;

export type Glued = "paint" | Exclude<MaterialId, "paint" | "quilt" | "decals" | "glow">;
/** One of the pieces that a shape was glued together from, so that whatever bounces off it can take it apart again: see src/play/solids-of.ts. */
export interface GluedPiece {
  stuff: Glued;
  /** How many of its corners are its own. They come one piece after the other. */
  corners: number;
  /** How it has been turned since it was cut. */
  turn: THREE.Quaternion;
}
const [PIECES, TURN] = ["pieces", "turn"];
/** Null: nobody has glued it here. */
export const piecesOf = ({ userData }: THREE.BufferGeometry): readonly GluedPiece[] | null => userData[PIECES] ?? null;
const turnOf = ({ userData }: THREE.BufferGeometry): THREE.Quaternion => userData[TURN] ?? new THREE.Quaternion();

/** Painted wood that is paler along its edges. Unlike the blocks of the walls, many boxes share one geometry. */
let edgedPaint: THREE.MeshStandardMaterial | undefined;
function makeEdgedPaint(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ map: drawnSurface("paint"), roughness: 0.75, vertexColors: true });
  litByHalls(material);
  return patch(material, "edged-paint", (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aBox; attribute vec3 aHalf; varying vec4 vBox; varying vec3 vHalf;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvBox = aBox; vHalf = aHalf;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec4 vBox; varying vec3 vHalf;${PALE_EDGES}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = paleEdge(diffuseColor.rgb, vBox.xyz, vHalf, min(0.0055, min(vHalf.x, min(vHalf.y, vHalf.z)) * 0.3));");
  });
}

/** Moves a piece to where it goes. Turns first, about x, then z, then y. */
export function put(geometry: THREE.BufferGeometry, x: number, y: number, z: number, { tilt = 0, lean = 0, turn = 0 }: { tilt?: number; lean?: number; turn?: number } = {}): THREE.BufferGeometry {
  // One after another, as each step rounds its numbers: multiplied together they would come out a hair different.
  for (const step of [new THREE.Matrix4().makeRotationX(tilt), new THREE.Matrix4().makeRotationZ(lean), new THREE.Matrix4().makeRotationY(turn), new THREE.Matrix4().makeTranslation(x, y, z)]) move(geometry, step);
  if (tilt || lean || turn) geometry.userData = { ...geometry.userData, [TURN]: new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, turn, lean, "YZX")).multiply(turnOf(geometry)) };
  if (geometry.boundingBox) geometry.computeBoundingBox();
  if (geometry.boundingSphere) geometry.computeBoundingSphere();
  return geometry;
}
/** Three's `applyMatrix4` to the last bit, on plain numbers. Only for matrices that turn and move. */
function move(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): void {
  const [xx, xy, xz, , yx, yy, yz, , zx, zy, zz, , toX, toY, toZ] = matrix.elements;
  const points = geometry.getAttribute("position"), { array: at } = points;
  for (let i = 0; i < at.length; i += 3) {
    const x = at[i]!, y = at[i + 1]!, z = at[i + 2]!;
    at[i] = xx * x + yx * y + zx * z + toX;
    at[i + 1] = xy * x + yy * y + zy * z + toY;
    at[i + 2] = xz * x + yz * y + zz * z + toZ;
  }
  points.needsUpdate = true;
  const [nxx, nxy, nxz, nyx, nyy, nyz, nzx, nzy, nzz] = new THREE.Matrix3().getNormalMatrix(matrix).elements;
  const normals = geometry.getAttribute("normal"), { array: facing } = normals;
  for (let i = 0; i < facing.length; i += 3) {
    const x = facing[i]!, y = facing[i + 1]!, z = facing[i + 2]!;
    const outX = nxx * x + nyx * y + nzx * z, outY = nxy * x + nyy * y + nzy * z, outZ = nxz * x + nyz * y + nzz * z;
    const shorter = 1 / (Math.sqrt(outX * outX + outY * outY + outZ * outZ) || 1);
    facing[i] = outX * shorter;
    facing[i + 1] = outY * shorter;
    facing[i + 2] = outZ * shorter;
  }
  normals.needsUpdate = true;
}
/** Tells the paint where a piece has edges, for a thing that has its middle at the origin. `half` is how far they are from it. On what `isRound`, x is how far out a point is. */
function edged(geometry: THREE.BufferGeometry, half: readonly [number, number, number], isRound = false): THREE.BufferGeometry {
  const { array } = geometry.getAttribute("position");
  const box = new Float32Array((array.length / 3) * 4);
  for (let i = 0, to = 0; i < array.length; i += 3, to += 4) {
    const x = array[i]!, y = array[i + 1]!, z = array[i + 2]!;
    box[to] = isRound ? Math.hypot(x, z) : x;
    box[to + 1] = y;
    box[to + 2] = isRound ? 0 : z;
  }
  return withConstant(geometry.setAttribute("aBox", new THREE.BufferAttribute(box, 4)), "aHalf", half);
}

/** A board or a block. */
export function board(width: number, height: number, depth: number, bevel = 0.02, metres = 0.9): THREE.BufferGeometry {
  const box = roundedCorners(width, height, depth, 2, Math.min(bevel, Math.min(width, height, depth) * 0.45));
  return edged(metreUv(box, metres, height > width && height > depth), [width / 2, height / 2, depth / 2]);
}
/** Something round, turned on a lathe about y, with its middle at the origin. */
export function turned(top: number, bottom: number, height: number, sides = 24, bevel = Math.min(top, bottom, height) * 0.18): THREE.BufferGeometry {
  const outline = [[0, -height / 2], [bottom - bevel, -height / 2], [bottom, -height / 2 + bevel], [top, height / 2 - bevel], [top - bevel, height / 2], [0, height / 2]].map(([x, y]) => new THREE.Vector2(x, y));
  const geometry = new THREE.LatheGeometry(outline, sides).toNonIndexed();
  geometry.computeVertexNormals();
  smoothRound(geometry);
  return edged(metreUv(geometry, 0.7), [Math.max(top, bottom), height / 2, 99], true);
}
/** Round again where cutting it into triangles made it flat, but sharp where it is meant to be. */
function smoothRound(geometry: THREE.BufferGeometry): void {
  const [position, normal] = [geometry.getAttribute("position"), geometry.getAttribute("normal")];
  for (let i = 0; i < position.count; i++) {
    const [x, z] = [position.getX(i), position.getZ(i)];
    const out = Math.hypot(normal.getX(i), normal.getZ(i));
    const reach = Math.hypot(x, z);
    if (reach > 1e-4 && out > 0.05) normal.setXYZ(i, (x / reach) * out, normal.getY(i), (z / reach) * out);
  }
}
/** Any other shape. It only wears in patches. */
export const plain = (source: THREE.BufferGeometry, metres = 0.7) => withConstant(withConstant(metreUv(source, metres), "aBox", [0, 0, 0, 0]), "aHalf", [99, 99, 99]);
/** A flat outline cut out of a board, facing +z with its back at z = 0. */
export const cutOut = (shape: THREE.Shape, depth: number, bevel = 0.006) => plain(new THREE.ExtrudeGeometry(shape, { depth: depth - bevel * 2, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 2, curveSegments: 20 }).translate(0, 0, bevel));
export function roundedShape(width: number, height: number, radius: number): THREE.Shape {
  const [x, y] = [width / 2, height / 2];
  return new THREE.Shape().moveTo(-x + radius, -y).lineTo(x - radius, -y).quadraticCurveTo(x, -y, x, -y + radius).lineTo(x, y - radius).quadraticCurveTo(x, y, x - radius, y).lineTo(-x + radius, y).quadraticCurveTo(-x, y, -x, y - radius).lineTo(-x, -y + radius).quadraticCurveTo(-x, -y, -x + radius, -y);
}
/** String, wire or wool through some points. */
export const cord = (points: readonly (readonly [number, number, number])[], radius: number, segments = 24) => plain(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point))), segments, radius, 7), 0.3);
/** A cord that gets thinner, from the first number to the second: a trunk, a tail, the end of a nightcap. */
export function tapered(points: readonly (readonly [number, number, number])[], from: number, to: number, { along = 12, sides = 8 } = {}): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point)));
  const tube = new THREE.TubeGeometry(curve, along, 1, sides);
  const position = tube.getAttribute("position");
  const [middle, at] = [new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < position.count; i++) {
    const part = Math.floor(i / (sides + 1)) / along;
    curve.getPointAt(part, middle);
    at.fromBufferAttribute(position, i).sub(middle).multiplyScalar(from + (to - from) * part).add(middle);
    position.setXYZ(i, at.x, at.y, at.z);
  }
  return plain(tube, 0.4);
}
/** Not quite round: a crumb, or a puff of cotton wool. */
export function crumb(radius: number, seed: number): THREE.BufferGeometry {
  const geometry = new THREE.IcosahedronGeometry(radius, 1);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    // The same point of two triangles has to move the same way.
    const grow = 1 + (new Random([position.getX(i), position.getY(i), position.getZ(i)].map((value) => Math.round((value / radius) * 500)).join() + seed).next() - 0.5) * 0.25;
    position.setXYZ(i, position.getX(i) * grow, position.getY(i) * grow, position.getZ(i) * grow);
  }
  return plain(softened(geometry));
}
/** A coat button, lying flat, one unit across. */
export function buttonShape(): THREE.BufferGeometry {
  const face = new THREE.Shape().absarc(0, 0, 0.5, 0, Math.PI * 2, false) as THREE.Shape;
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) face.holes.push(new THREE.Path().absarc(x * 0.12, y * 0.12, 0.062, 0, Math.PI * 2, true) as THREE.Path);
  return mergeGeometries([plain(new THREE.ExtrudeGeometry(face, { depth: 0.09, bevelEnabled: false, curveSegments: 14 }).rotateX(-Math.PI / 2)), plain(new THREE.TorusGeometry(0.43, 0.07, 7, 28).rotateX(Math.PI / 2).translate(0, 0.09, 0))])!;
}

/** Collects the pieces of one thing that moves together. */
export class Workbench {
  private readonly pieces = new Map<Glued, { geometry: THREE.BufferGeometry; turn: THREE.Quaternion }[]>();
  private readonly name: string;
  private readonly random: Random;
  /** The same name has the same grain. Whoever finds the thing in a scene is told it, too. */
  constructor(name: string) {
    this.name = name;
    this.random = new Random(name);
  }
  /** `wear` is how badly paint has been treated, from 0 to 1. Without a colour, a surface keeps the one it was photographed in. */
  add(stuff: Glued, geometry: THREE.BufferGeometry, color?: THREE.ColorRepresentation, wear = 0.3): this {
    const piece = geometry.index ? geometry.toNonIndexed() : geometry;
    const uv = piece.getAttribute("uv");
    // Every piece is cut from another place in the plank.
    const [u, v] = [this.random.next(), this.random.next()];
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + u, uv.getY(i) + v);
    const { r, g, b } = new THREE.Color(color ?? "#fff");
    if (stuff === "paint") {
      withConstant(piece, "color", [r, g, b]);
      const box = piece.getAttribute("aBox");
      for (let i = 0; i < box.count; i++) box.setW(i, wear);
    } else {
      withConstant(piece, "aOwn", [r, g, b, color === undefined ? 1 : 0]);
      for (const name of ["aBox", "aHalf"]) piece.deleteAttribute(name);
    }
    piece.clearGroups();
    const pieces = this.pieces.get(stuff);
    const made = { geometry: piece, turn: turnOf(geometry) };
    if (pieces) pieces.push(made);
    else this.pieces.set(stuff, [made]);
    return this;
  }
  async glue(): Promise<THREE.Group> {
    const group = new THREE.Group();
    group.name = this.name;
    for (const [stuff, pieces] of this.pieces) {
      const material = stuff === "paint" ? (edgedPaint ??= makeEdgedPaint()) : await toyMaterial(stuff);
      const whole = mergeGeometries(pieces.map(({ geometry }) => geometry))!;
      whole.userData[PIECES] = pieces.map(({ geometry, turn }): GluedPiece => ({ stuff, corners: geometry.getAttribute("position").count, turn }));
      const mesh = new THREE.Mesh(whole, material);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

let glass: THREE.MeshStandardMaterial | undefined;
/** Jam jars and marble runs. */
export function glassMaterial(): THREE.MeshStandardMaterial {
  if (glass) return glass;
  glass = new THREE.MeshStandardMaterial({ color: "#d6efe6", roughness: 0.08, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide });
  litByHalls(glass);
  return glass;
}

/** By what is drawn of each, for `scrap`. */
const labels = new WeakMap<THREE.Object3D, Label>();
/** Lettering on paper, card or tin, that faces +z. Sizes are in thousandths of a metre. `glow` keeps it readable in the dark. */
export class Label {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly width: number;
  private readonly height: number;
  private readonly look: PlateLook;
  constructor(lines: TextLine[], width: number, height: number, look: PlateLook, glow = 0.12) {
    [this.width, this.height, this.look] = [width, height, look];
    const map = this.draw(lines);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.85, emissive: "#fff", emissiveMap: map, emissiveIntensity: glow, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    litByHalls(material);
    readable(material);
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    this.mesh.receiveShadow = true;
    labels.set(this.mesh, this);
  }
  private draw(lines: TextLine[]): THREE.Texture {
    const scale = Math.min(2600, 1024 / Math.max(this.width, this.height));
    return plateTexture(lines.map((line) => ({ ...line, size: (line.size * scale) / 1000 })), Math.round(this.width * scale), Math.round(this.height * scale), this.look, this.width * 31);
  }
  write(lines: TextLine[]): void {
    const { material } = this.mesh;
    material.map!.dispose();
    material.map = material.emissiveMap = this.draw(lines);
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.map!.dispose();
    this.mesh.material.dispose();
  }
}

/** Whether there is something to read on it, and nothing else. */
export const isLabel = (object: THREE.Object3D): boolean => labels.has(object);
/** Frees the shapes a thing was made of, and its labels. Its materials belong to everybody. So do the shapes of a model, but those come back by themselves when they are next drawn. */
export function scrap(root: THREE.Object3D): void {
  root.traverse((node) => {
    const label = labels.get(node);
    if (label) return label.dispose();
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) node.geometry.dispose();
    if (node instanceof THREE.SkinnedMesh) node.skeleton.dispose();
  });
}
/** The same, with every picture that was drawn for it. One that somebody else uses as well comes back by itself, too. */
export function scrapWithPictures(root: THREE.Object3D): void {
  scrap(root);
  root.traverse((node) => {
    if (node instanceof THREE.Light) node.dispose();
    if (!(node instanceof THREE.Mesh)) return;
    for (const { map, emissiveMap } of [node.material].flat() as Partial<THREE.MeshStandardMaterial>[]) for (const picture of [map, emissiveMap]) if (picture instanceof THREE.CanvasTexture) picture.dispose();
  });
}
