import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { ToyWord } from "../../shared/indexer-toy.ts";
import { JAR_WORDS } from "../../shared/indexer-toy.ts";
import type { Measure } from "../../shared/types.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { eggFront, face } from "../world/face.ts";
import { patch, readable } from "../world/toys.ts";
import { board, cord, cutOut, glassMaterial, PAINT, plain, put, roundedShape, turned, Workbench } from "../world/workshop.ts";
import { drawChoice, drawJar, JAR_PAPER, PAPER } from "./indexer-toy-pictures.ts";

// Everything the toy is made of. Its origin is on the desk, in the middle, and it faces +z. Metres.

export const TOY = { width: 0.47, height: 0.9 };
export const NOTE_RADIUS = 0.0112;
/** Along the ramp, from left to right. The hole is over the jar. */
export const RAMP = { left: -0.17, right: 0.118, top: 0.548, bottom: 0.503, z: 0.022, hole: { x: -0.03, half: 0.035 }, mouth: { x: -0.128, y: 0.578 } };
export const JAR = { x: -0.03, z: 0.024, base: 0.24, foot: 0.05, radius: 0.05, high: 0.09 };
export const BUCKET = { x: 0.155, z: 0.03, base: 0.24, high: 0.15 };
export const BELT = { y: 0.733, z: 0.006, half: 0.205, size: 0.04, count: 9 };
export const WHEELS = { y: 0.194, z: 0.052, wide: 0.4 };
export const TRAY = { y: 0.04, z: 0.1, apart: 0.148 };
/** The plate of a sieve lies in the gap of the ramp, and leans towards whoever looks. Its middle, from the foot of its card. */
const PLATE = { width: 0.068, depth: 0.066, thick: 0.007, y: 0.1205, z: 0.029, lean: Math.PI / 4, hole: 0.0188 };
const CARD = { width: 0.112, height: 0.148, thick: 0.01, picture: 0.1 };
export const PIECE = { width: 0.128, height: 0.12, thick: 0.02 };
export const SOCKETS = [new THREE.Vector3(-0.128, 0.59, 0.058), new THREE.Vector3(-0.03, 0.39, -0.018), new THREE.Vector3(JAR.x, JAR.base, JAR.z)] as const;
export const DOOR = { x: -0.163, y: 0.24, width: 0.082, height: 0.14, z: 0.008 };
export const EYES = { x: 0.078, y: 0.662, z: 0.07, apart: 0.051, white: 0.043, black: 0.025 };
/** Each kind of note has its own shape and its own colour, so either is enough to tell them apart. */
export const SHAPES = [{ color: PAINT.red }, { color: "#2f86dd" }, { color: PAINT.yellow }] as const;

const BACK = -0.034;

function starShape(size: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const reach = i % 2 ? size * 0.55 : size;
    shape[i ? "lineTo" : "moveTo"](Math.cos(angle) * reach, Math.sin(angle) * reach);
  }
  return shape;
}
/** A ball, a cube and a star: the holes of a shape sorter. */
export function outlineOf(kind: number, size: number): THREE.Shape {
  if (kind === 0) return new THREE.Shape().absarc(0, 0, size, 0, Math.PI * 2, false) as THREE.Shape;
  return kind === 1 ? roundedShape(size * 1.8, size * 1.8, size * 0.24) : starShape(size * 1.3);
}
export async function noteMeshes(count: number): Promise<THREE.InstancedMesh[]> {
  const solids = [plain(new THREE.SphereGeometry(NOTE_RADIUS, 16, 12)), board(NOTE_RADIUS * 1.75, NOTE_RADIUS * 1.75, NOTE_RADIUS * 1.75, 0.0022), cutOut(starShape(NOTE_RADIUS * 1.35), NOTE_RADIUS * 1.3, 0.0016).translate(0, 0, -NOTE_RADIUS * 0.65)];
  return Promise.all(solids.map(async (solid, kind) => {
    const { geometry, material } = (await new Workbench(`note ${kind}`).add("paint", solid, SHAPES[kind]!.color, 0).glue()).children[0] as THREE.Mesh;
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.count = 0;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }));
}

/** So much pale paper in the sun would wash its own writing out. */
const PAPER_SHADE = 0.66;
export function paperMaterial(canvas: HTMLCanvasElement): THREE.MeshStandardMaterial {
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, color: new THREE.Color().setScalar(PAPER_SHADE), roughness: 0.9, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.07, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  litByHalls(material);
  return readable(material);
}

/** A piece to choose, and the picture that goes on it. */
export interface Choice {
  object: THREE.Group;
  picture: HTMLCanvasElement;
  /** From a square of one metre to where that is glued on. */
  place: THREE.Matrix4;
}
const gluedOn = (y: number, z: number, width: number, paper: { width: number; height: number }) => new THREE.Matrix4().makeScale(width, (width * paper.height) / paper.width, 1).setPosition(0, y, z + 0.0004);

/** The pictures of all the pieces are on one sheet, and drawn at once: each would be another draw call. */
export class Pictures {
  readonly mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  constructor(pictures: HTMLCanvasElement[]) {
    // Paper round each, or its neighbour shows at the edge from further away.
    const gap = 8;
    const [wide, high] = [Math.max(...pictures.map(({ width }) => width)) + gap * 2, Math.max(...pictures.map(({ height }) => height)) + gap * 2];
    const columns = Math.ceil(Math.sqrt(pictures.length));
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [wide * columns, high * Math.ceil(pictures.length / columns)];
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#f4ead0";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const parts = new Float32Array(pictures.length * 4);
    for (const [i, picture] of pictures.entries()) {
      const [x, y] = [(i % columns) * wide + gap, Math.floor(i / columns) * high + gap];
      context.drawImage(picture, x, y);
      parts.set([x / canvas.width, 1 - (y + picture.height) / canvas.height, picture.width / canvas.width, picture.height / canvas.height], i * 4);
    }
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.setAttribute("aPart", new THREE.InstancedBufferAttribute(parts, 4));
    const material = patch(paperMaterial(canvas), "toy-pictures", (shader) => {
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec4 aPart;").replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv = vEmissiveMapUv = uv * aPart.zw + aPart.xy;");
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, pictures.length);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
  }
  /** Puts each where its piece is now, in the order they were given. Call it every frame. */
  glue(group: THREE.Object3D, pieces: readonly { object: THREE.Object3D; place: THREE.Matrix4 }[]): void {
    const { mesh } = this;
    const from = group.matrixWorld.clone().invert();
    const at = new THREE.Matrix4();
    for (const [i, { object, place }] of pieces.entries()) {
      // One in a hand isn't in the group.
      object.updateWorldMatrix(true, false);
      mesh.setMatrixAt(i, object.visible ? at.multiplyMatrices(from, object.matrixWorld).multiply(place) : at.makeScale(0, 0, 0));
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.map!.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}

/** Slots in the front of its head: a picture of the machine it is to read. */
export const contractBlock = ({ picture, word }: ToyWord, index: number): Promise<Choice> => headBlock(picture, drawChoice(picture, word), index);
export async function headBlock(name: string, picture: HTMLCanvasElement, index: number): Promise<Choice> {
  const { width, height, thick } = PIECE;
  const color = [PAINT.orange, PAINT.teal][index % 2]!;
  const bench = new Workbench(`block ${name}`).add("paint", put(board(width, height, thick, 0.009), 0, height / 2, 0), color, 0.5);
  // Two studs on its back, for the two holes in the head.
  for (const side of [-1, 1]) bench.add("paint", put(turned(0.008, 0.008, 0.012, 16, 0.002), side * 0.034, height / 2, -thick / 2 - 0.004, { tilt: Math.PI / 2 }));
  return { object: await bench.glue(), picture, place: gluedOn(height / 2, thick / 2, width * 0.9, PAPER) };
}

const holeIn = (shape: THREE.Shape, kind: number, size: number) => {
  shape.holes.push(new THREE.Path().setFromPoints(outlineOf(kind, size).getPoints(20)));
  return shape;
};
/** A plate with one hole in it, for the gap in the ramp, on a card that says what fits. That falls through, and down in front of its own picture. */
export async function sievePiece({ picture, word }: ToyWord, kind: number): Promise<Choice> {
  const { color } = SHAPES[kind]!;
  const { width, depth, thick, y, z, lean, hole } = PLATE;
  const bench = new Workbench(`sieve ${kind} ${picture}`).add("paint", put(board(CARD.width, CARD.height, CARD.thick, 0.004), 0, CARD.height / 2, 0), color, 0.4);
  // Dark behind the hole, so that it is seen to be one.
  bench.add("paint", put(board(width, 0.05, 0.002, 0.0008), 0, CARD.height - 0.029, CARD.thick / 2), "#2a1712", 0);
  const plate = cutOut(holeIn(roundedShape(width, depth, 0.008), kind, hole), thick, 0.0012).translate(0, 0, -thick);
  const rim = cutOut(holeIn(outlineOf(kind, hole + 0.0055), kind, hole), 0.0024, 0.0006);
  bench.add("paint", put(plate, 0, y, z, { tilt: -lean }), color, 0.3).add("paint", put(rim, 0, y, z, { tilt: -lean }), "#fff3d6", 0.1);
  const high = (CARD.picture * PAPER.height) / PAPER.width;
  return { object: await bench.glue(), picture: drawChoice(picture, word), place: gluedOn(0.003 + high / 2, CARD.thick / 2, CARD.picture, PAPER) };
}

/** A jam jar on a wooden foot. Its origin is under the foot. */
export async function jarPiece(kind: Measure["kind"]): Promise<Choice> {
  const { foot, radius, high } = JAR;
  const bench = new Workbench(`jar ${kind}`);
  const color = { count: PAINT.green, unique: PAINT.pink, sum: PAINT.navy }[kind];
  bench.add("paint", put(board(PIECE.width, foot, 0.08, 0.008), 0, foot / 2, 0), color, 0.4);
  bench.add("paint", put(plain(new THREE.TorusGeometry(radius + 0.001, 0.0042, 10, 40)), 0, foot + high, 0, { tilt: Math.PI / 2 }), PAINT.cream, 0.2).add("paint", put(turned(radius * 0.96, radius, 0.006, 32, 0.002), 0, foot + 0.003, 0), PAINT.cream, 0.2);
  if (kind === "unique") {
    // Somebody at the door who never forgets a face.
    const [x, y] = [radius + 0.029, foot + 0.034];
    bench.add("paint", put(board(0.036, y, 0.05, 0.005), x, y / 2, 0), PAINT.pink, 0.4);
    bench.add("paint", put(turned(0.0085, 0.015, 0.036, 18, 0.004), x, y + 0.018, 0.004), PAINT.navy, 0.2).add("paint", put(plain(new THREE.SphereGeometry(0.0165, 18, 14)), x, y + 0.048, 0.004), "#f1c9a0");
    bench.add("paint", put(turned(0.0135, 0.0152, 0.013, 18, 0.002), x, y + 0.065, 0.004), PAINT.red, 0.1).add("paint", put(turned(0.02, 0.02, 0.003, 18, 0.001), x, y + 0.059, 0.007), PAINT.red, 0.1);
    face(bench, "paint", { at: [x, y + 0.048, 0.004], width: 0.033, front: eggFront(0.0165, 0.0165, 0.0165), isPlain: true });
    // A finger, up.
    bench.add("paint", cord([[x - 0.008, y + 0.026, 0.012], [x - 0.019, y + 0.034, 0.016], [x - 0.02, y + 0.052, 0.016]], 0.003, 10), "#f1c9a0");
  }
  if (kind === "sum") for (const side of [-1, 1]) bench.add("paint", cord([[side * radius, foot + high, 0], [side * 0.064, foot + high * 0.6, 0], [side * 0.058, foot, 0]], 0.0028, 12), "#f0c04a");
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, high, 36, 1, true), glassMaterial());
  glass.position.y = foot + high / 2;
  glass.renderOrder = 2;
  return { object: (await bench.glue()).add(glass), picture: drawJar(kind, JAR_WORDS[kind]), place: gluedOn(foot / 2, 0.04, 0.1, JAR_PAPER) };
}

/** All that never moves. */
export function cabinet(): Promise<THREE.Group> {
  const bench = new Workbench("indexer toy");

  // A back with a round top, on a foot that can't be knocked over.
  bench.add("wood", put(board(0.44, 0.76, 0.02, 0.012), 0, 0.385, BACK));
  bench.add("paint", put(board(0.46, 0.04, 0.19, 0.012), 0, 0.02, 0.036), PAINT.red, 0.5);
  bench.add("paint", put(board(0.455, 0.013, 0.09, 0.005), 0, 0.2335, 0.014), PAINT.yellow, 0.5);
  // The number stands in a long window.
  bench.add("paint", put(board(0.45, 0.018, 0.05, 0.006), 0, WHEELS.y - 0.031, WHEELS.z), PAINT.red, 0.5);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.022, 0.076, 0.072, 0.007), side * 0.213, WHEELS.y, WHEELS.z), PAINT.red, 0.5).add("paint", put(board(0.02, 0.5, 0.05, 0.007), side * 0.217, 0.49, 0), side < 0 ? PAINT.yellow : PAINT.teal, 0.5);
  bench.add("paint", put(board(WHEELS.wide + 0.01, 0.07, 0.004, 0.001), 0, WHEELS.y, BACK + 0.014), "#3a2418");
  // Its head, with a frame to slot a block into.
  bench.add("paint", put(board(0.45, 0.152, 0.07, 0.014), 0, 0.655, 0.008), PAINT.teal, 0.5);
  bench.add("paint", put(board(PIECE.width + 0.006, PIECE.height + 0.006, 0.004, 0.004), RAMP.mouth.x, 0.65, 0.0435), "#1d3f3c");
  for (const side of [-1, 1]) bench.add("paint", put(board(0.008, PIECE.height + 0.02, 0.02, 0.003), RAMP.mouth.x + side * 0.0705, 0.65, 0.05), PAINT.yellow, 0.4).add("paint", put(turned(0.0095, 0.0095, 0.004, 16, 0.001), RAMP.mouth.x + side * 0.034, 0.65, 0.0452, { tilt: Math.PI / 2 }), "#0d1d1c");
  bench.add("paint", put(board(0.149, 0.009, 0.026, 0.003), RAMP.mouth.x, 0.5845, 0.05), PAINT.yellow, 0.4);
  // Reading glasses, for somebody who reads everything, and a mouth that is always a bit pleased.
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.TorusGeometry(EYES.white + 0.003, 0.0052, 10, 40)), EYES.x + side * EYES.apart, EYES.y, EYES.z - 0.012), PAINT.red, 0.2);
  bench.add("paint", put(board(0.014, 0.009, 0.01, 0.003), EYES.x, EYES.y + 0.01, EYES.z - 0.01), PAINT.red, 0.2);
  bench.add("paint", cord([[EYES.x - 0.026, 0.603, 0.045], [EYES.x, 0.594, 0.046], [EYES.x + 0.03, 0.606, 0.045]], 0.0028, 14), "#0f2422");
  // The rails the blocks go by on, out of one tunnel and into the other.
  bench.add("wood", put(board(0.45, 0.01, 0.05, 0.003), 0, BELT.y - 0.004, BELT.z));
  for (const side of [-1, 1]) bench.add("paint", put(board(0.052, 0.066, 0.068, 0.012), side * (BELT.half + 0.004), BELT.y + 0.03, BELT.z), PAINT.orange, 0.5).add("paint", put(cutOut(roundedShape(0.042, 0.046, 0.012), 0.002, 0.0004), side * (BELT.half - 0.0225), BELT.y + 0.024, BELT.z, { turn: -side * (Math.PI / 2) }), "#20130d");
  // The ramp, in two halves, and a lip so low that everything on it can be seen.
  const slope = Math.atan2(RAMP.bottom - RAMP.top, RAMP.right - RAMP.left);
  for (const [from, to] of [[RAMP.left, RAMP.hole.x - RAMP.hole.half], [RAMP.hole.x + RAMP.hole.half, RAMP.right]] as const) {
    const long = (to - from) / Math.cos(slope);
    const [x, y] = [(from + to) / 2, rampY((from + to) / 2) - NOTE_RADIUS - 0.005];
    bench.add("wood", put(board(long, 0.009, 0.048, 0.003), x, y, RAMP.z - 0.009, { lean: slope })).add("paint", put(board(long, 0.014, 0.005, 0.002), x, y + 0.002, RAMP.z + 0.018, { lean: slope }), PAINT.orange, 0.4);
  }
  bench.add("paint", put(board(0.008, 0.034, 0.05, 0.003), RAMP.left - 0.002, RAMP.top + 0.004, RAMP.z - 0.01), PAINT.orange, 0.4);
  // A ledge with two ends, for the card of a sieve to stand on.
  bench.add("paint", put(board(CARD.width + 0.02, 0.007, 0.014, 0.002), SOCKETS[1].x, SOCKETS[1].y - 0.004, SOCKETS[1].z), PAINT.orange, 0.4);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.006, 0.02, 0.014, 0.002), SOCKETS[1].x + side * (CARD.width / 2 + 0.006), SOCKETS[1].y + 0.004, SOCKETS[1].z), PAINT.orange, 0.4);
  // Ears for the question to hang between.
  for (const side of [-1, 1]) bench.add("paint", put(turned(0.012, 0.012, 0.11, 18, 0.004), side * 0.19, 0.832, BACK), PAINT.red, 0.4).add("paint", put(plain(new THREE.SphereGeometry(0.019, 18, 12)), side * 0.19, 0.89, BACK), PAINT.yellow, 0.3);
  // Behind the little door it is dark.
  bench.add("paint", put(board(DOOR.width, DOOR.height, 0.004, 0.003), DOOR.x, DOOR.y + DOOR.height / 2, BACK + 0.012), "#2a1a12");
  return bench.glue();
}

/** Where the middle of a note is that rolls along the ramp. */
export const rampY = (x: number) => RAMP.top + ((RAMP.bottom - RAMP.top) * (x - RAMP.left)) / (RAMP.right - RAMP.left);

/** All of it in two boxes that nobody sees: what lights up round it is its outer edge, and not each of its parts. */
export function silhouette(): THREE.Mesh {
  const mesh = new THREE.Mesh(mergeGeometries([put(board(TOY.width, 0.77, 0.15, 0.02), 0, 0.385, 0.03), put(board(0.42, 0.14, 0.06, 0.02), 0, 0.83, BACK)])!, new THREE.MeshBasicMaterial());
  mesh.visible = false;
  return mesh;
}

/** Hinged on its left edge. */
export async function littleDoor(): Promise<THREE.Group> {
  const { width, height } = DOOR;
  const bench = new Workbench("little door").add("paint", put(board(width, height, 0.009, 0.004), width / 2, height / 2, 0), PAINT.blue, 0.5);
  for (const y of [0.27, 0.72]) bench.add("paint", put(board(width * 0.68, height * 0.34, 0.004, 0.002), width / 2, height * y, 0.005), "#7ba6cf", 0.3);
  bench.add("paint", put(plain(new THREE.SphereGeometry(0.0062, 16, 12)), width * 0.88, height * 0.5, 0.01), "#f0c04a");
  // Pencilled braces: what is behind it is writing.
  const braces = (x: number, way: 1 | -1) => cord([[x + way * 0.007, height * 0.82, 0.0085], [x, height * 0.79, 0.0085], [x + way * 0.001, height * 0.745, 0.0085], [x - way * 0.006, height * 0.72, 0.0085], [x + way * 0.001, height * 0.695, 0.0085], [x, height * 0.65, 0.0085], [x + way * 0.007, height * 0.62, 0.0085]], 0.0014, 20);
  bench.add("paint", braces(width * 0.36, 1), "#1d2c40").add("paint", braces(width * 0.64, -1), "#1d2c40");
  return bench.glue();
}

/** It eats whatever nobody asked for. Its origin is under it. */
export async function hungryBucket(): Promise<THREE.Group> {
  const { high } = BUCKET;
  const bench = new Workbench("hungry bucket");
  const outline = [[0, 0], [0.034, 0], [0.038, 0.004], [0.049, high], [0.0525, high], [0.0525, high + 0.007], [0.046, high + 0.007], [0.036, 0.012], [0, 0.012]].map(([x, y]) => new THREE.Vector2(x, y));
  bench.add("paint", plain(new THREE.LatheGeometry(outline, 34)), PAINT.green, 0.2).add("paint", put(turned(0.044, 0.044, 0.002, 30, 0.0005), 0, high - 0.012, 0), "#1c2a1c");
  const out = (y: number) => 0.038 + (y / high) * 0.0115;
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.0125, 18, 14)), side * 0.0155, 0.108, out(0.108) - 0.004), "#fffaf0").add("paint", put(plain(new THREE.SphereGeometry(0.0074, 12, 10)), side * 0.0155, 0.109, out(0.108) + 0.0048), "#2a1a1c").add("paint", put(plain(new THREE.SphereGeometry(0.0024, 8, 6)), side * 0.0155 - 0.0026, 0.1125, out(0.108) + 0.0112), "#ffffff");
  bench.add("paint", put(cutOut(roundedShape(0.046, 0.026, 0.0125), 0.008, 0.002), 0, 0.066, out(0.066) - 0.0055, { tilt: -0.08 }), "#2c1412").add("paint", put(cutOut(roundedShape(0.028, 0.01, 0.0045), 0.004, 0.001), 0, 0.06, out(0.066) + 0.001, { tilt: -0.08 }), PAINT.pink, 0.1);
  for (const x of [-0.009, 0.007]) bench.add("paint", put(board(0.011, 0.008, 0.003, 0.0012), x, 0.0745, out(0.066) + 0.0025), "#fff8e4", 0.05);
  return bench.glue();
}

export async function eyes(): Promise<{ whites: THREE.Group; pupils: THREE.Group }> {
  const whites = new Workbench("indexer eyes");
  const pupils = new Workbench("indexer pupils");
  for (const side of [-1, 1]) {
    whites.add("gloss", put(plain(new THREE.SphereGeometry(EYES.white, 28, 20).scale(1, 1, 0.3)), side * EYES.apart, 0, 0), "#fffaf0");
    pupils.add("gloss", put(plain(new THREE.SphereGeometry(EYES.black, 20, 14).scale(1, 1, 0.3)), side * EYES.apart, 0, 0), "#2a1a1c").add("gloss", put(plain(new THREE.SphereGeometry(0.0078, 12, 9).scale(1, 1, 0.4)), side * EYES.apart - 0.0085, 0.0095, 0.0072), "#ffffff");
  }
  return { whites: await whites.glue(), pupils: await pupils.glue() };
}

export async function chainBlocks(): Promise<THREE.InstancedMesh> {
  const size = BELT.size;
  const bench = new Workbench("chain block").add("paint", put(board(size * 0.86, size * 0.86, size * 0.86, 0.004), 0, size * 0.43, 0), "#ecc98a", 0.5).add("paint", put(board(size * 0.2, size * 0.24, size * 0.3, 0.003), size * 0.5, size * 0.4, 0), PAINT.red, 0.2);
  const { geometry, material } = (await bench.glue()).children[0] as THREE.Mesh;
  const mesh = new THREE.InstancedMesh(geometry, material, BELT.count);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** A moth, for a jar that nothing fell into. Its wings are its two children. */
export async function moth(): Promise<THREE.Group> {
  const body = await new Workbench("moth").add("felt", plain(new THREE.CapsuleGeometry(0.004, 0.016, 4, 10)), "#3b2a20").glue();
  const wing = new THREE.Shape().moveTo(0, 0.009).quadraticCurveTo(0.03, 0.03, 0.032, 0.012).quadraticCurveTo(0.024, 0, 0.018, -0.002).quadraticCurveTo(0.024, -0.02, 0.006, -0.014).lineTo(0, -0.004);
  for (const side of [-1, 1]) {
    const flap = await new Workbench("wing").add("felt", plain(new THREE.ShapeGeometry(wing))).glue();
    (flap.children[0] as THREE.Mesh).material = wingMaterial();
    flap.scale.x = side;
    body.add(flap);
  }
  return body;
}
let wingPaint: THREE.MeshStandardMaterial | undefined;
function wingMaterial(): THREE.MeshStandardMaterial {
  if (wingPaint) return wingPaint;
  wingPaint = new THREE.MeshStandardMaterial({ color: "#7d5636", roughness: 1, side: THREE.DoubleSide });
  litByHalls(wingPaint);
  return wingPaint;
}

/** A paper that can be written on again. Sizes are in thousandths of a metre. */
export class Paper {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly canvas = document.createElement("canvas");
  private readonly size: { width: number; height: number };
  private readonly look: { paper: string; edge?: string };
  constructor(width: number, height: number, look: { paper: string; edge?: string }, dots = 1024) {
    this.size = { width: width * 1000, height: height * 1000 };
    this.look = look;
    this.canvas.width = Math.round(dots * Math.min(1, width / height));
    this.canvas.height = Math.round(dots * Math.min(1, height / width));
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), paperMaterial(this.canvas));
    this.mesh.receiveShadow = true;
  }
  /** Lines are broken to the width, and all of it shrinks until it fits. */
  write(parts: { text: string; size: number; color?: string; font?: string; align?: "left" | "center" }[], margin = 10): void {
    const { canvas, size, look } = this;
    const context = canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = look.paper;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = canvas.width / size.width;
    context.scale(scale, scale);
    if (look.edge) {
      context.strokeStyle = look.edge;
      context.lineWidth = 2;
      context.strokeRect(3, 3, size.width - 6, size.height - 6);
    }
    context.textBaseline = "alphabetic";
    for (let shrink = 1; shrink > 0.3; shrink *= 0.93) {
      const rows = parts.flatMap(({ text, size: big, color = "#2e2018", font = FONTS.hand, align = "center" }) => {
        context.font = `400 ${big * shrink}px ${font}`;
        return broken(context, text, size.width - margin * 2).map((row) => ({ row: align === "center" ? row.trim() : row, big: big * shrink, color, font, align }));
      });
      const high = rows.reduce((sum, { big }) => sum + big * 1.18, 0);
      if (high > size.height - margin && shrink > 0.35) continue;
      let y = align(rows[0]?.align, size.height, high, margin);
      for (const { row, big, color, font, align } of rows) {
        context.font = `400 ${big}px ${font}`;
        context.textAlign = align;
        context.fillStyle = color;
        const x = align === "center" ? size.width / 2 : margin;
        context.fillText(row, x, y + big * 0.86);
        // A thick pencil: thin letters fade when they are small.
        context.strokeStyle = color;
        context.lineWidth = big * 0.045;
        context.strokeText(row, x, y + big * 0.86);
        y += big * 1.18;
      }
      break;
    }
    this.mesh.material.map!.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.map!.dispose();
    this.mesh.material.dispose();
  }
}
const align = (kind: "left" | "center" | undefined, height: number, high: number, margin: number) => (kind === "left" ? margin : (height - high) / 2);
/** Between words, and inside one that is longer than a line. What a line begins with stays: code is indented. */
function broken(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => {
    const rows: string[] = [];
    const indent = /^ */.exec(line)![0];
    let row = "";
    for (const word of line.split(/(?<= )(?=\S)/)) {
      if (row.trim() && context.measureText((row + word).trimEnd()).width > width) {
        rows.push(row);
        row = `${indent}  ${word}`;
      } else row += word;
      while (context.measureText(row.trimEnd()).width > width && row.length > 8) {
        let keep = row.length - 1;
        while (keep > 4 && context.measureText(row.slice(0, keep)).width > width) keep--;
        rows.push(row.slice(0, keep));
        row = `${indent}  ${row.slice(keep)}`;
      }
    }
    return [...rows, row];
  });
}
