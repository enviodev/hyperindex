import * as THREE from "three";
import type { ToyBlock, ToyWord } from "../../shared/indexer-toy.ts";
import { JAR_WORDS } from "../../shared/indexer-toy.ts";
import type { Measure } from "../../shared/types.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import { board, cord, cutOut, glassMaterial, PAINT, plain, put, roundedShape, turned, Workbench } from "../world/workshop.ts";
import { drawChoice, drawJar, JAR_PAPER, PAPER } from "./indexer-toy-pictures.ts";

// Everything the toy is made of. Its origin is on the desk, in the middle, and it faces +z. Metres.

export const TOY = { width: 0.47, height: 0.9 };
export const NOTE_RADIUS = 0.0112;
/** Along the ramp, from left to right. The hole is over the jar. */
export const RAMP = { left: -0.17, right: 0.118, top: 0.548, bottom: 0.503, z: 0.022, hole: { x: -0.03, half: 0.026 }, mouth: { x: -0.128, y: 0.578 } };
export const JAR = { x: -0.03, z: 0.024, base: 0.24, foot: 0.05, radius: 0.05, high: 0.09 };
export const BUCKET = { x: 0.155, z: 0.03, base: 0.24, high: 0.15 };
export const BELT = { y: 0.733, z: 0.006, half: 0.205, size: 0.04, count: 9 };
export const WHEELS = { y: 0.194, z: 0.052, wide: 0.4 };
export const TRAY = { y: 0.04, z: 0.1, apart: 0.148 };
export const PIECE = { width: 0.128, height: 0.12, thick: 0.02 };
export const SOCKETS = [new THREE.Vector3(-0.128, 0.59, 0.058), new THREE.Vector3(-0.03, 0.378, 0.058), new THREE.Vector3(JAR.x, JAR.base, JAR.z)] as const;
export const DOOR = { x: -0.163, y: 0.24, width: 0.082, height: 0.14, z: 0.008 };
export const EYES = { x: 0.078, y: 0.662, z: 0.07, apart: 0.051, white: 0.043, black: 0.02 };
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

function sticker(canvas: HTMLCanvasElement, width: number, height: number): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.12, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  litByHalls(material);
  readable(material);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.receiveShadow = true;
  return mesh;
}

/** Slots in the front of its head: a picture of the machine it is to read. */
export async function contractBlock({ picture, word }: ToyBlock, index: number): Promise<THREE.Group> {
  const { width, height, thick } = PIECE;
  const color = [PAINT.orange, PAINT.teal][index % 2]!;
  const bench = new Workbench(`block ${picture}`).add("paint", put(board(width, height, thick, 0.009), 0, height / 2, 0), color, 0.5);
  // Two studs on its back, for the two holes in the head.
  for (const side of [-1, 1]) bench.add("paint", put(turned(0.008, 0.008, 0.012, 16, 0.002), side * 0.034, height / 2, -thick / 2 - 0.004, { tilt: Math.PI / 2 }));
  const face = sticker(drawChoice(picture, word), width * 0.9, (width * 0.9 * PAPER.height) / PAPER.width);
  face.position.set(0, height / 2, thick / 2 + 0.0004);
  return (await bench.glue()).add(face);
}

/** Hangs under the hole in the ramp. What has the shape of its hole falls through. */
export async function sievePiece({ picture, word }: ToyWord, kind: number): Promise<THREE.Group> {
  const { width, height, thick } = PIECE;
  const { color } = SHAPES[kind]!;
  const bench = new Workbench(`sieve ${kind} ${picture}`);
  const body = new THREE.Shape().moveTo(-width / 2, 0.008).quadraticCurveTo(-width / 2, 0, -width / 2 + 0.008, 0).lineTo(width / 2 - 0.008, 0).quadraticCurveTo(width / 2, 0, width / 2, 0.008);
  body.lineTo(width / 2, height - 0.006).quadraticCurveTo(width / 2, height, width / 2 - 0.006, height).lineTo(-width / 2 + 0.006, height).quadraticCurveTo(-width / 2, height, -width / 2, height - 0.006).lineTo(-width / 2, 0.008);
  bench.add("paint", put(cutOut(body, thick, 0.004), 0, 0, -thick / 2), color, 0.4);
  // The hole itself, dark, with a rim of its own colour, over a corner of the picture.
  const [x, y] = [width / 2 - 0.021, height - 0.021];
  bench.add("paint", put(cutOut(outlineOf(kind, 0.021), 0.004, 0.001), x, y, thick / 2 + 0.001), "#fff3d6", 0.1).add("paint", put(cutOut(outlineOf(kind, 0.0155), 0.003, 0.0006), x, y, thick / 2 + 0.0035), "#2a1712", 0);
  const face = sticker(drawChoice(picture, word), width * 0.9, (width * 0.9 * PAPER.height) / PAPER.width);
  face.position.set(0, height / 2, thick / 2 + 0.0004);
  return (await bench.glue()).add(face);
}

/** A jam jar on a wooden foot. Its origin is under the foot. */
export async function jarPiece(kind: Measure["kind"]): Promise<THREE.Group> {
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
    for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.0028, 8, 8)), x + side * 0.006, y + 0.049, 0.0198), "#17120f");
    // A finger, up.
    bench.add("paint", cord([[x - 0.008, y + 0.026, 0.012], [x - 0.019, y + 0.034, 0.016], [x - 0.02, y + 0.052, 0.016]], 0.003, 10), "#f1c9a0");
  }
  if (kind === "sum") for (const side of [-1, 1]) bench.add("paint", cord([[side * radius, foot + high, 0], [side * 0.064, foot + high * 0.6, 0], [side * 0.058, foot, 0]], 0.0028, 12), "#f0c04a");
  const glass = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, high, 36, 1, true), glassMaterial());
  glass.position.y = foot + high / 2;
  glass.renderOrder = 2;
  const label = sticker(drawJar(kind, JAR_WORDS[kind]), 0.1, (0.1 * JAR_PAPER.height) / JAR_PAPER.width);
  label.position.set(0, foot / 2, 0.0404);
  return (await bench.glue()).add(glass, label);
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
    bench.add("wood", put(board(long, 0.009, 0.054, 0.003), x, y, RAMP.z - 0.012, { lean: slope })).add("paint", put(board(long, 0.014, 0.005, 0.002), x, y + 0.002, RAMP.z + 0.018, { lean: slope }), PAINT.orange, 0.4);
  }
  bench.add("paint", put(board(0.008, 0.034, 0.05, 0.003), RAMP.left - 0.002, RAMP.top + 0.004, RAMP.z - 0.01), PAINT.orange, 0.4);
  // Two pegs that a sieve hangs from.
  for (const side of [-1, 1]) bench.add("wood", put(turned(0.007, 0.007, 0.06, 14, 0.002), SOCKETS[1].x + side * 0.052, SOCKETS[1].y + PIECE.height * 0.5, 0.012, { tilt: Math.PI / 2 }));
  // Ears for the question to hang between.
  for (const side of [-1, 1]) bench.add("paint", put(turned(0.012, 0.012, 0.11, 18, 0.004), side * 0.19, 0.832, BACK), PAINT.red, 0.4).add("paint", put(plain(new THREE.SphereGeometry(0.019, 18, 12)), side * 0.19, 0.89, BACK), PAINT.yellow, 0.3);
  // Behind the little door it is dark.
  bench.add("paint", put(board(DOOR.width, DOOR.height, 0.004, 0.003), DOOR.x, DOOR.y + DOOR.height / 2, BACK + 0.012), "#2a1a12");
  return bench.glue();
}

/** Where the middle of a note is that rolls along the ramp. */
export const rampY = (x: number) => RAMP.top + ((RAMP.bottom - RAMP.top) * (x - RAMP.left)) / (RAMP.right - RAMP.left);

/** A box for the toy to stand on, where something else is in front of it. Its top is at `high`. */
export const toyStand = (high: number) => {
  const bench = new Workbench("toy stand").add("paint", put(board(0.32, high, 0.17, 0.008), 0, high / 2, 0), PAINT.yellow, 0.6);
  for (const y of [0.25, 0.75]) bench.add("paint", put(board(0.324, 0.014, 0.174, 0.003), 0, high * y, 0), PAINT.orange, 0.5);
  return bench.glue();
};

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
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.0125, 18, 14)), side * 0.0155, 0.108, out(0.108) - 0.004), "#fffaf0").add("paint", put(plain(new THREE.SphereGeometry(0.0058, 12, 10)), side * 0.0155 - 0.002, 0.112, out(0.108) + 0.0065), "#17120f");
  bench.add("paint", put(cutOut(roundedShape(0.046, 0.026, 0.0125), 0.008, 0.002), 0, 0.066, out(0.066) - 0.0055, { tilt: -0.08 }), "#2c1412").add("paint", put(cutOut(roundedShape(0.028, 0.01, 0.0045), 0.004, 0.001), 0, 0.06, out(0.066) + 0.001, { tilt: -0.08 }), PAINT.pink, 0.1);
  for (const x of [-0.009, 0.007]) bench.add("paint", put(board(0.011, 0.008, 0.003, 0.0012), x, 0.0745, out(0.066) + 0.0025), "#fff8e4", 0.05);
  return bench.glue();
}

export async function eyes(): Promise<{ whites: THREE.Group; pupils: THREE.Group }> {
  const whites = new Workbench("indexer eyes");
  const pupils = new Workbench("indexer pupils");
  for (const side of [-1, 1]) {
    whites.add("gloss", put(plain(new THREE.SphereGeometry(EYES.white, 28, 20).scale(1, 1, 0.3)), side * EYES.apart, 0, 0), "#fffaf0");
    pupils.add("gloss", put(plain(new THREE.SphereGeometry(EYES.black, 20, 14).scale(1, 1, 0.3)), side * EYES.apart, 0, 0), "#17120f").add("gloss", put(plain(new THREE.SphereGeometry(0.0058, 10, 8).scale(1, 1, 0.4)), side * EYES.apart + 0.007, 0.007, 0.006), "#ffffff");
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
  const body = await new Workbench("moth").add("felt", plain(new THREE.CapsuleGeometry(0.004, 0.016, 4, 10)), "#7b6a55").glue();
  const wing = new THREE.Shape().moveTo(0, 0.009).quadraticCurveTo(0.03, 0.03, 0.032, 0.012).quadraticCurveTo(0.024, 0, 0.018, -0.002).quadraticCurveTo(0.024, -0.02, 0.006, -0.014).lineTo(0, -0.004);
  for (const side of [-1, 1]) {
    const flap = await new Workbench("wing").add("felt", plain(new THREE.ShapeGeometry(wing)), "#d8c4a0").glue();
    (flap.children[0] as THREE.Mesh).material = wingMaterial();
    flap.scale.x = side;
    body.add(flap);
  }
  return body;
}
let wingPaint: THREE.MeshStandardMaterial | undefined;
function wingMaterial(): THREE.MeshStandardMaterial {
  if (wingPaint) return wingPaint;
  wingPaint = new THREE.MeshStandardMaterial({ color: "#d8c4a0", roughness: 1, side: THREE.DoubleSide });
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
    this.mesh = sticker(this.canvas, width, height);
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
        return broken(context, text, size.width - margin * 2).map((row) => ({ row, big: big * shrink, color, font, align }));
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
