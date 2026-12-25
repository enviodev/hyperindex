import * as THREE from "three";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { movingMaterial } from "../engine/raytrace-surface.ts";
import { Crowd, type Model } from "../world/assets.ts";
import { eggFront, face, flatFront } from "../world/face.ts";
import { loadPart, loadToyModel, metreUv } from "../world/toys.ts";
import { board, cord, crumb, plain, put, turned, Workbench } from "../world/workshop.ts";
import type { HatId, PropId } from "./kinds.ts";
import { atRest, pose, type Point, type Pose, type Toy } from "./moves.ts";

// What toys are made of: painted wood, turned on a lathe, like the wagon. Many of each shape are drawn
// at once. A toy a metre tall stands on the origin and faces +z.

/** What isn't somebody, or held by somebody. */
export type SceneryId = "duck" | "duckCart" | "string" | "stall" | "crumbs" | "snow" | "domino" | "switch" | "marble" | "sheet" | "bigParcel" | "puff" | "flame";
export type BodyId = "body" | "head" | "headAsleep" | "rat" | "elephant" | HatId | PropId | SceneryId | "contact";

const WOOD = "#e2b684";
const INK = "#1b1512";
const CREAM = "#f3e2bf";
const RED = "#c93c2c";
const YELLOW = "#efb52f";
const BRASS = "#d8a848";
const DARK = "#6a5a86";
const PLUM = "#6a5a86";
const CORAL = "#ee8a78";
const HONEY = "#c98d5c";
const SKY = "#8fc0f2";
const BLUSH = "#f2b3b0";
const FUR = "#e6cdb6";

/** Turned on a lathe, bare along its lowest edge, where it has been put down a thousand times. */
function lathe(outline: readonly (readonly [out: number, up: number])[], sides: number): THREE.BufferGeometry {
  const geometry = plain(new THREE.LatheGeometry(outline.map(([x, y]) => new THREE.Vector2(x, y)), sides).toNonIndexed(), 0.6);
  const [position, box, half] = [geometry.getAttribute("position"), geometry.getAttribute("aBox"), geometry.getAttribute("aHalf")];
  for (let i = 0; i < position.count; i++) {
    box.setXYZ(i, Math.hypot(position.getX(i), position.getZ(i)), position.getY(i) - NECK / 2, 0);
    half.setXYZ(i, 0.257, NECK / 2 + 0.002, 99);
  }
  return geometry;
}
const ball = (radius: number, x: number, y: number, z: number, across = 10, up = 7) => plain(new THREE.SphereGeometry(radius, across, up).translate(x, y, z), 0.5);
const egg = ([across, high, deep]: readonly [number, number, number], x: number, y: number, z: number, sides = 14, up = 10) => plain(new THREE.SphereGeometry(1, sides, up).scale(across, high, deep).translate(x, y, z), 0.5);
/** A cord that gets thinner, from the first number to the second: a trunk, a tail, the end of a nightcap. */
function tapered(points: readonly (readonly [number, number, number])[], from: number, to: number, { along = 12, sides = 8 } = {}): THREE.BufferGeometry {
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
/** What it holds a thing with. */
const fist = (x: number, y: number, z: number) => ball(0.066, x, y, z, 8, 6);
const rod = (radius: number, length: number, y = 0) => put(turned(radius, radius, length, 8), 0, y, 0);

/** Of a toy that is a metre tall: from the floor to where its head sits, and from there to the top of a bare head. */
export const NECK = 0.52;
export const HEAD_TALL = 0.46;
/** Where the elephant's tail ends, and a string can be tied to it. */
export const TAIL = -0.52;
/** The tip of it. */
export const RAT_NOSE = { y: 0.605, z: 0.395 };
/** The ball that a head is, from where it sits on the body. */
export const HEAD = { radius: 0.26, y: 0.2 };
/** Hats were turned for a ball of 20 centimetres, and this puts them on the head as it is. */
const onHead = (hat: THREE.BufferGeometry) => hat.translate(0, -0.15, 0).scale(HEAD.radius / 0.205, HEAD.radius / 0.205, HEAD.radius / 0.205).translate(0, HEAD.y, 0);
/** The seam between the two coats of paint. */
const DIP = 0.2;
const SHAPES = {
  // Two coats: the lower one is a darker shade of whatever colour the toy is.
  body: (bench) => {
    bench.add("paint", lathe([[0, 0], [0.2, 0], [0.245, 0.03], [0.255, 0.08], [0.246, DIP]], 18), "#d2c8ca", 0.7);
    bench.add("paint", lathe([[0.25, DIP - 0.012], [0.248, DIP + 0.008], [0.228, 0.33], [0.19, 0.43], [0.12, 0.49], [0, NECK - 0.01]], 18), "#ffffff", 0.55);
    // Feet that can't walk, and arms that don't reach each other.
    for (const side of [-1, 1]) {
      bench.add("paint", egg([0.085, 0.058, 0.1], side * 0.115, 0.05, 0.2, 10, 6), "#ebe2e0", 0);
      bench.add("paint", egg([0.058, 0.098, 0.062], 0, -0.06, 0, 8, 6).rotateZ(side * 0.62).translate(side * 0.21, 0.375, 0.04), "#ffffff", 0);
    }
  },
  // A bare ball with a face. It sits on the body without a neck.
  head: (bench: Workbench, isAsleep = false) => {
    bench.add("wood", plain(new THREE.SphereGeometry(HEAD.radius, 22, 15).translate(0, HEAD.y, 0), 0.5));
    face(bench, "wood", { at: [0, HEAD.y, 0], width: HEAD.radius * 2, front: eggFront(HEAD.radius, HEAD.radius, HEAD.radius), isAsleep, isPlain: true });
  },
  headAsleep: (bench) => SHAPES.head(bench, true),
  /** Without a colour, everybody can wear it in their own. */
  cap: (bench: Workbench, color?: string) => {
    bench.add("felt", onHead(plain(new THREE.SphereGeometry(0.213, 14, 5, 0, Math.PI * 2, 0, Math.PI * 0.42).scale(0.97, 0.8, 0.97).translate(0, 0.215, -0.012), 0.8)), color);
    bench.add("felt", onHead(put(turned(0.206, 0.206, 0.045, 14), 0, 0.262, -0.012)), PLUM);
    bench.add("felt", onHead(put(turned(0.115, 0.115, 0.022, 12, 0.005), 0, 0.262, 0.165, { tilt: 0.16 })), PLUM);
    bench.add("felt", onHead(ball(0.03, 0, 0.392, -0.012, 8, 5)), CREAM);
  },
  hardHat: (bench) => {
    bench.add("gloss", onHead(plain(new THREE.SphereGeometry(0.222, 16, 6, 0, Math.PI * 2, 0, Math.PI * 0.42).scale(0.95, 0.95, 0.95).translate(0, 0.2, -0.01))), YELLOW);
    bench.add("gloss", onHead(put(turned(0.246, 0.246, 0.024, 16, 0.006), 0, 0.252, 0.012)), YELLOW);
    bench.add("gloss", onHead(put(board(0.05, 0.05, 0.3, 0.02), 0, 0.408, -0.01)), YELLOW);
  },
  /** For whoever works where it is warm, and was called out of bed for it. Its end hangs down, so that a hard hat goes on top. */
  nightcap: (bench) => {
    bench.add("felt", tapered([[0, 0.31, -0.01], [0.02, 0.43, -0.03], [0.13, 0.49, -0.04], [0.26, 0.43, -0.03], [0.32, 0.3, 0], [0.33, 0.2, 0.02]], 0.225, 0.035, { along: 14, sides: 14 }));
    bench.add("felt", plain(new THREE.TorusGeometry(0.222, 0.036, 7, 22).rotateX(Math.PI / 2).translate(0, 0.335, 0), 0.4), CREAM);
    bench.add("felt", ball(0.055, 0.33, 0.16, 0.025, 10, 7), CREAM);
  },
  /** Serious, as far as that goes on a round head. */
  bowler: (bench) => {
    bench.add("felt", egg([0.215, 0.215, 0.215], 0, 0.36, -0.01, 18, 10), PLUM);
    bench.add("felt", put(turned(0.222, 0.222, 0.05, 18), 0, 0.385, -0.01), CORAL);
    bench.add("felt", plain(new THREE.TorusGeometry(0.265, 0.028, 6, 24).rotateX(Math.PI / 2).translate(0, 0.35, -0.01), 0.4), PLUM);
    bench.add("felt", put(turned(0.27, 0.27, 0.022, 20), 0, 0.35, -0.01), PLUM);
  },
  // As big as whoever carries it: it is what says that this is a porter.
  parcel: (bench) => {
    bench.add("card", put(board(0.5, 0.4, 0.46, 0.012, 1.4), 0, 0.2, 0));
    for (const [width, depth] of [[0.514, 0.045], [0.045, 0.474]] as const) bench.add("card", put(board(width, 0.414, depth, 0.004), 0, 0.2, 0), RED);
    for (const side of [-1, 1]) bench.add("card", plain(new THREE.TorusGeometry(0.052, 0.017, 5, 10).scale(1.35, 0.8, 1).rotateX(Math.PI / 2 - 0.5).rotateZ(side * 0.35).translate(side * 0.07, 0.435, 0)), RED);
  },
  case: (bench) => {
    bench.add("paint", put(board(0.16, 0.36, 0.52, 0.03), 0, -0.24, 0), CORAL, 0.6);
    for (const z of [-0.15, 0.15]) bench.add("paint", put(board(0.172, 0.372, 0.05, 0.012), 0, -0.24, z), CREAM, 0.5);
    bench.add("paint", plain(new THREE.TorusGeometry(0.07, 0.016, 5, 10, Math.PI).rotateY(Math.PI / 2).translate(0, -0.06, 0)), PLUM, 0);
    bench.add("paint", fist(0, 0.01, 0), WOOD, 0.8);
  },
  broom: (bench) => {
    bench.add("paint", rod(0.045, 1.06, 0.12), RED, 0.5);
    bench.add("paint", put(board(0.54, 0.1, 0.13, 0.02), 0, -0.4, 0), RED, 0.5);
    bench.add("paint", put(board(0.52, 0.2, 0.12, 0.02), 0, -0.54, 0), "#f0d58c", 0);
    bench.add("paint", put(board(0.526, 0.024, 0.126, 0.004), 0, -0.49, 0), DARK, 0);
    for (const [x, y] of [[0, 0], [0, 0.24]] as const) bench.add("paint", fist(x, y, -0.02), WOOD, 0.8);
  },
  pole: (bench) => {
    bench.add("paint", rod(0.045, 2.3, 0.62), CREAM, 0.3);
    for (const y of [-0.3, 0.12, 0.54, 0.96, 1.38]) bench.add("paint", put(turned(0.048, 0.048, 0.12, 8, 0.008), 0, y, 0), RED, 0.3);
    bench.add("paint", put(turned(0.09, 0.055, 0.1, 10, 0.014), 0, 1.8, 0), BRASS, 0);
    bench.add("paint", fist(0, 0, -0.02), WOOD, 0.8);
  },
  // On its own, leaning on whatever it has to reach.
  ladder: (bench) => {
    for (const side of [-1, 1]) bench.add("paint", put(board(0.09, 2.7, 0.09, 0.03), side * 0.24, 1.35, 0), YELLOW, 0.9);
    for (let i = 0; i < 8; i++) bench.add("paint", put(turned(0.045, 0.045, 0.46, 8), 0, 0.28 + i * 0.31, 0, { lean: Math.PI / 2 }), RED, 0.9);
  },
  bulb: (bench) => {
    bench.add("gloss", plain(new THREE.SphereGeometry(0.15, 14, 10).scale(1, 1.12, 1).translate(0, 0.24, 0)), "#fff0b8");
    bench.add("gloss", put(turned(0.085, 0.062, 0.13, 12, 0.012), 0, 0.05, 0), BRASS);
    bench.add("gloss", put(turned(0.03, 0.03, 0.03, 8, 0.006), 0, -0.025, 0), INK);
  },
  envelope: (bench) => {
    bench.add("paper", put(board(0.5, 0.34, 0.018, 0.006, 1.2), 0, 0, 0), "#fbefd9");
    for (const side of [-1, 1]) bench.add("paper", put(board(0.3, 0.012, 0.022, 0.003), side * 0.122, 0.055, 0.001, { lean: side * 0.62 }), "#a98a62");
    bench.add("paper", put(turned(0.04, 0.04, 0.03, 10, 0.006), 0, -0.03, 0.006, { tilt: Math.PI / 2 }), RED);
  },
  satchel: (bench) => {
    bench.add("felt", put(board(0.13, 0.26, 0.32, 0.04), 0, 0, 0), HONEY);
    bench.add("felt", put(board(0.145, 0.15, 0.335, 0.03), 0, 0.07, 0), "#dba56c");
    bench.add("felt", put(turned(0.02, 0.02, 0.02, 8, 0.004), -0.08, 0, 0, { lean: Math.PI / 2 }), BRASS);
    bench.add("felt", cord([[0.03, 0.12, 0.1], [0.2, 0.36, 0.2], [0.44, 0.34, 0], [0.2, 0.36, -0.2], [0.03, 0.12, -0.1]], 0.022, 20), "#dba56c");
  },
  // Never empty.
  shovel: (bench) => {
    bench.add("paint", rod(0.045, 0.86, 0.1), "#dba56c", 0.8);
    bench.add("paint", put(board(0.2, 0.08, 0.08, 0.035), 0, 0.54, 0), RED, 0.4);
    bench.add("paint", put(board(0.34, 0.36, 0.05, 0.024), 0, -0.48, 0.02), RED, 0.7);
    bench.add("paint", crumb(0.15, 3).scale(1.05, 0.95, 0.75).translate(0, -0.48, 0.1), "#f6f8ff", 0);
    for (const y of [0, 0.3]) bench.add("paint", fist(0, y, -0.02), WOOD, 0.8);
  },
  // Lies over two laps, and reaches the carpet.
  blanket: (bench) => {
    const over = new THREE.SphereGeometry(1, 26, 8, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();
    const position = over.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      const fold = 1 + 0.055 * Math.sin(Math.atan2(z, x) * 9) * (1 - y) + 0.05 * (1 - y) ** 3;
      position.setXYZ(i, Math.sign(x) * Math.abs(x) ** 0.7 * 0.56 * fold, y ** 0.7 * 0.4, Math.sign(z) * Math.abs(z) ** 0.8 * 0.4 * fold);
    }
    over.computeVertexNormals();
    bench.add("knit", metreUv(over, 0.7));
  },
  mug: (bench) => {
    bench.add("gloss", plain(new THREE.LatheGeometry([[0, -0.13], [0.11, -0.13], [0.125, -0.11], [0.125, 0.13], [0.105, 0.13], [0.105, 0.08], [0, 0.08]].map(([x, y]) => new THREE.Vector2(x, y)), 16)));
    bench.add("gloss", plain(new THREE.TorusGeometry(0.07, 0.02, 6, 12, Math.PI).rotateZ(-Math.PI / 2).translate(0.12, 0, 0)));
    bench.add("gloss", put(turned(0.104, 0.104, 0.012, 14, 0.002), 0, 0.09, 0), "#8a5330");
  },
  // What burns in it is a `flame`.
  lamp: (bench) => {
    bench.add("paint", put(turned(0.12, 0.14, 0.05, 12, 0.01), 0, -0.36, 0), RED, 0.4);
    bench.add("paint", put(turned(0.06, 0.13, 0.09, 12, 0.01), 0, -0.1, 0), RED, 0.4);
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) bench.add("paint", put(turned(0.025, 0.025, 0.2, 6), x * 0.082, -0.24, z * 0.082), PLUM, 0);
    bench.add("paint", plain(new THREE.TorusGeometry(0.055, 0.022, 6, 10, Math.PI).translate(0, -0.06, 0)), PLUM, 0);
    bench.add("paint", fist(0, 0.01, 0), WOOD, 0.8);
  },
  // A great heap of it, taller than he can see over. The top ones stick out.
  paper: (bench) => {
    for (let i = 0; i < 9; i++) bench.add("paper", put(board(0.44, 0.07, 0.34, 0.006, 1), Math.sin(i * 2.3) * 0.02, i * 0.078, Math.cos(i * 1.7) * 0.018, { turn: Math.sin(i * 1.9) * (0.05 + i * 0.012) }), i % 3 === 1 ? "#cfc09f" : "#e2d8c0");
  },
  sheet: (bench) => {
    const page = new THREE.PlaneGeometry(0.44, 0.34, 6, 4).toNonIndexed();
    const position = page.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setZ(i, Math.sin(position.getX(i) * 7) * 0.035);
    page.computeVertexNormals();
    bench.add("paper", metreUv(page, 1), "#e2d8c0");
  },
  frame: (bench) => {
    bench.add("paint", put(board(0.78, 0.08, 0.07, 0.02), 0, 0.31, 0), BRASS, 0.2);
    bench.add("paint", put(board(0.78, 0.08, 0.07, 0.02), 0, -0.31, 0), BRASS, 0.2);
    for (const side of [-1, 1]) bench.add("paint", put(board(0.08, 0.7, 0.07, 0.02), side * 0.35, 0, 0), BRASS, 0.2);
    bench.add("paint", put(board(0.64, 0.56, 0.03, 0.004), 0, 0, 0), "#9fd0c0", 0);
    // A sun over two hills. It is worth a house.
    bench.add("paint", put(turned(0.085, 0.085, 0.02, 14, 0.004), 0.14, 0.11, 0.018, { tilt: Math.PI / 2 }), YELLOW, 0);
    bench.add("paint", plain(new THREE.CylinderGeometry(0.2, 0.2, 0.02, 18, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(-0.12, -0.26, 0.018)), "#57995a", 0);
    bench.add("paint", plain(new THREE.CylinderGeometry(0.16, 0.16, 0.02, 18, 1, false, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(0.16, -0.26, 0.024)), "#2f8a8c", 0);
  },
  tin: (bench) => {
    bench.add("paint", put(board(0.2, 0.26, 0.38, 0.05), 0, -0.2, 0), "#4a82bd", 0.5);
    bench.add("paint", put(board(0.21, 0.045, 0.39, 0.01), 0, -0.14, 0), CREAM, 0.4);
    bench.add("paint", plain(new THREE.TorusGeometry(0.085, 0.016, 5, 10, Math.PI).rotateY(Math.PI / 2).translate(0, -0.07, 0)), PLUM, 0);
    bench.add("paint", fist(0, 0.03, 0), WOOD, 0.8);
  },
  key: (bench) => {
    bench.add("gold", plain(new THREE.TorusGeometry(0.13, 0.036, 8, 18).translate(0, 0.42, 0)), BRASS);
    bench.add("gold", rod(0.036, 0.52, 0.04), BRASS);
    for (const [y, width] of [[-0.13, 0.16], [-0.03, 0.11]] as const) bench.add("gold", put(board(width, 0.06, 0.04, 0.008), width / 2, y, 0), BRASS);
  },
  /** Fat, and so pleased with itself that it can't sleep. */
  coin: (bench) => {
    bench.add("gloss", put(turned(0.2, 0.2, 0.075, 26, 0.026), 0, 0.2, 0, { tilt: Math.PI / 2 }), "#f5a13c");
    bench.add("gloss", plain(new THREE.TorusGeometry(0.168, 0.02, 6, 26).translate(0, 0.2, 0.034)), "#ffc46a");
    face(bench, "gloss", { at: [0, 0.2, 0], width: 0.3, front: flatFront(0.036) });
  },
  /** A very small paper on a very large cushion. */
  bond: (bench) => {
    bench.add("felt", egg([0.25, 0.075, 0.19], 0, 0.075, 0, 18, 10), CORAL);
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) bench.add("felt", ball(0.032, x * 0.19, 0.07, z * 0.145, 8, 6), BRASS);
    bench.add("felt", put(turned(0.042, 0.042, 0.22, 12, 0.012), 0, 0.182, 0, { lean: Math.PI / 2 }), "#fff4dc");
    bench.add("felt", put(turned(0.048, 0.048, 0.04, 12, 0.008), 0, 0.182, 0, { lean: Math.PI / 2 }), PLUM);
  },
  /** With a leaf, and lying on nothing: it stands up by itself. */
  lemon: (bench) => {
    bench.add("gloss", egg([0.034, 0.033, 0.034], 0, 0.036, 0, 16, 12), YELLOW).add("gloss", ball(0.011, 0, 0.069, 0, 10, 6), YELLOW).add("gloss", ball(0.009, 0, 0.004, 0, 8, 5), YELLOW);
    bench.add("gloss", egg([0.017, 0.004, 0.009], 0.015, 0.078, 0, 8, 5), "#7fb58a");
    face(bench, "gloss", { at: [0, 0.036, 0], width: 0.068, front: eggFront(0.034, 0.033, 0.034), isPlain: true });
  },
  yam: (bench) => {
    bench.add("gloss", egg([0.062, 0.04, 0.041], 0, 0.04, 0, 18, 12), "#ef8f4c");
    for (const side of [-1, 1]) bench.add("gloss", ball(0.012, side * 0.06, 0.044, 0, 8, 6), "#dd7d5c");
    face(bench, "gloss", { at: [0, 0.04, 0], width: 0.085, front: eggFront(0.062, 0.04, 0.041), isPlain: true });
  },

  /** Round, and made of felt. A metre tall like everybody, which is a lot for him. */
  rat: (bench) => {
    bench.add("felt", egg([0.31, 0.29, 0.33], 0, 0.28, -0.06, 18, 12), FUR).add("felt", egg([0.22, 0.2, 0.12], 0, 0.25, 0.2, 14, 9), CREAM);
    bench.add("felt", egg([0.31, 0.27, 0.29], 0, 0.64, 0.06, 20, 14), FUR);
    for (const side of [-1, 1]) {
      bench.add("felt", egg([0.185, 0.185, 0.05], side * 0.25, 0.86, -0.03, 16, 10), FUR).add("felt", egg([0.125, 0.125, 0.03], side * 0.25, 0.855, 0.012, 14, 8), BLUSH);
      bench.add("felt", egg([0.075, 0.05, 0.1], side * 0.15, 0.045, 0.24, 10, 6), BLUSH).add("felt", egg([0.055, 0.06, 0.06], side * 0.19, 0.33, 0.25, 8, 6), FUR);
    }
    face(bench, "felt", { at: [0, 0.64, 0.06], width: 0.6, front: eggFront(0.31, 0.27, 0.29) });
    bench.add("felt", ball(0.048, 0, RAT_NOSE.y, RAT_NOSE.z - 0.04, 12, 8), "#ee8a92");
    bench.add("felt", tapered([[0, 0.12, -0.36], [0.05, 0.08, -0.52], [0.18, 0.09, -0.62], [0.24, 0.2, -0.68]], 0.042, 0.022, { along: 12, sides: 7 }), BLUSH);
  },
  elephant: (bench) => {
    bench.add("felt", egg([0.31, 0.27, 0.35], 0, 0.36, -0.13, 20, 13), SKY);
    for (const [x, z] of [[1, 0.06], [-1, 0.06], [1, -0.3], [-1, -0.3]] as const) {
      bench.add("felt", put(turned(0.1, 0.112, 0.24, 14, 0.035), x * 0.17, 0.12, z), SKY);
      bench.add("felt", egg([0.07, 0.03, 0.02], x * 0.17, 0.03, z + 0.1, 10, 6), CREAM);
    }
    bench.add("felt", egg([0.31, 0.28, 0.28], 0, 0.7, 0.13, 22, 15), SKY);
    for (const side of [-1, 1]) {
      bench.add("felt", egg([0.2, 0.225, 0.045], 0, 0, 0, 18, 12).rotateY(side * -0.35).translate(side * 0.4, 0.7, 0.02), SKY);
      bench.add("felt", egg([0.14, 0.165, 0.03], 0, 0, 0.028, 16, 10).rotateY(side * -0.35).translate(side * 0.405, 0.695, 0.02), BLUSH);
    }
    face(bench, "felt", { at: [0, 0.7, 0.13], width: 0.6, front: eggFront(0.31, 0.28, 0.28) });
    // Up at the end, like somebody who has a question.
    bench.add("felt", tapered([[0, 0.64, 0.36], [0, 0.55, 0.47], [0, 0.44, 0.53], [0, 0.39, 0.62], [0, 0.44, 0.69]], 0.085, 0.052, { along: 14, sides: 12 }), SKY).add("felt", ball(0.055, 0, 0.445, 0.692, 12, 8), SKY);
    bench.add("felt", tapered([[0, 0.45, -0.44], [0, 0.42, -0.5], [0, 0.4, TAIL]], 0.028, 0.02, { along: 6, sides: 6 }), SKY).add("felt", ball(0.036, 0, 0.4, TAIL, 8, 6), PLUM);
  },

  duckCart: (bench) => {
    bench.add("paint", put(board(0.3, 0.05, 0.42, 0.018), 0, 0.12, 0), RED, 0.6);
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      bench.add("paint", put(turned(0.085, 0.085, 0.045, 14, 0.01), x * 0.185, 0.085, z * 0.14, { lean: Math.PI / 2 }), YELLOW, 0.5);
      bench.add("paint", put(turned(0.022, 0.022, 0.06, 8, 0.005), x * 0.19, 0.085, z * 0.14, { lean: Math.PI / 2 }), CREAM, 0);
    }
  },
  /** A metre long, along z. */
  string: (bench) => {
    bench.add("paint", plain(new THREE.CylinderGeometry(0.014, 0.014, 1, 6, 4).rotateX(Math.PI / 2).translate(0, 0, 0.5)), CREAM, 0);
  },
  // Stripes, a counter, and nothing under it.
  stall: (bench) => {
    for (let i = 0; i < 5; i++) bench.add("paint", put(board(0.2, 0.46, 0.05, 0.012), (i - 2) * 0.2, 0.24, 0.22), i % 2 ? CREAM : RED, 0.5);
    bench.add("paint", put(board(1.12, 0.07, 0.52, 0.02), 0, 0.5, 0), WOOD, 0.8);
    for (const side of [-1, 1]) bench.add("paint", put(board(0.05, 0.46, 0.44, 0.012), side * 0.48, 0.24, 0), RED, 0.5);
  },
  crumbs: (bench) => {
    for (let i = 0; i < 15; i++) {
      const [angle, out] = [i * 2.4, 0.055 * Math.sqrt(i) + 0.02];
      const size = 0.07 + ((i * 7) % 5) * 0.012;
      bench.add("matt", crumb(size, i).translate(Math.cos(angle) * out * 1.15, Math.max(0.03, 0.24 - out * 0.95), Math.sin(angle) * out * 1.15), i % 3 ? "#f3d3a0" : "#d9a478");
    }
  },
  snow: (bench) => {
    for (let i = 0; i < 6; i++) bench.add("matt", crumb(0.24 - i * 0.02, i + 40).scale(1, 0.75, 1).translate(Math.cos(i * 2.1) * 0.17, 0.09 + (i > 3 ? 0.12 : 0), Math.sin(i * 2.1) * 0.17), "#eef3ff");
  },
  // At the end of a row of dominoes. The last of them falls on the red one.
  switch: (bench) => {
    bench.add("paint", put(board(0.36, 0.14, 0.36, 0.03), 0, 0.07, 0), CREAM, 0.6);
    bench.add("paint", rod(0.045, 0.42, 0.33), PLUM, 0);
    bench.add("paint", ball(0.085, 0, 0.56, 0), RED, 0.2);
  },
  puff: (bench) => {
    bench.add("matt", crumb(0.1, 5), "#d9cbb4");
  },
} satisfies Partial<Record<BodyId, (bench: Workbench) => void>>;

/** The doorman's cap, for somebody who isn't one of the crowd. */
export function capShape(color: string): Promise<THREE.Group> {
  const bench = new Workbench("a cap that was lent");
  SHAPES.cap(bench, color);
  return bench.glue();
}

type LoadedShape = Pick<Model, "parts">;
/** One of the animals by itself, a metre tall and facing +z, for a job. */
export async function animalShape(id: "rat" | "elephant"): Promise<THREE.Group> {
  const bench = new Workbench(id);
  SHAPES[id](bench);
  return bench.glue();
}
async function carved(id: keyof typeof SHAPES): Promise<LoadedShape> {
  const bench = new Workbench(id);
  SHAPES[id](bench);
  const group = await bench.glue();
  return { parts: (group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]).map(({ geometry, material }) => ({ geometry, material })) };
}

/** Where something as wide as a metre keeps the light off the floor. It has an edge, like every shadow here. */
function contactShadow(): LoadedShape {
  const size = 64;
  const alpha = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const out = Math.hypot((i % size) + 0.5 - size / 2, Math.floor(i / size) + 0.5 - size / 2) / (size / 2);
    alpha.set([0, 0, 0, 255 * smoothstep(0.86, 0.76, out)], i * 4);
  }
  const map = new THREE.DataTexture(alpha, size, size);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0.34, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  return { parts: [{ geometry: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), material: material as THREE.Material as THREE.MeshStandardMaterial }] };
}
let contact: LoadedShape | undefined;

const loaded = new Map<BodyId, Promise<LoadedShape>>();
function loadShape(id: BodyId): Promise<LoadedShape> {
  let shape = loaded.get(id);
  if (!shape) loaded.set(id, (shape = load(id)));
  return shape;
}
function load(id: BodyId): Promise<LoadedShape> {
  if (Object.hasOwn(SHAPES, id)) return carved(id as keyof typeof SHAPES);
  switch (id) {
    case "duck":
      return loadToyModel("rubber_duck_toy");
    case "flame":
      return loadPart("lampBulb");
    case "contact":
      return Promise.resolve((contact ??= contactShadow()));
    default:
      return loadPart(id as "domino" | "marble" | "bigParcel");
  }
}
/** What throws a shadow in the lamp. Each costs another draw. */
const SHADOWED: ReadonlySet<BodyId> = new Set(["body", "head", "headAsleep", "elephant", "rat", "parcel", "domino", "stall"]);

// ---- How things are held ----

interface Grip {
  at: readonly [x: number, y: number, z: number];
  tilt?: number;
  turn?: number;
  lean?: number;
  size?: number;
  /** It goes where the head goes. */
  isOnHead?: true;
}
/** For a toy a metre tall. Everything is in the hand that is nearer to the line when it goes your way. */
const GRIPS: Record<PropId, Grip> = {
  parcel: { at: [0, NECK + HEAD_TALL - 0.005, 0], isOnHead: true },
  case: { at: [0.4, 0.46, 0.05], size: 1.05 },
  broom: { at: [0.34, 0.53, 0.3], tilt: -0.36, turn: 0.2, lean: -0.22, size: 0.85 },
  pole: { at: [0.35, 0.51, 0.11] },
  ladder: { at: [0, 0, 0.3] },
  bulb: { at: [0.24, 0.34, 0.32], size: 0.85 },
  lemon: { at: [0.16, 0.36, 0.36], size: 4, turn: 0.3 },
  yam: { at: [0.14, 0.36, 0.36], size: 3.6, turn: 0.3 },
  envelope: { at: [0, 0.27, 0.33], tilt: -0.12 },
  satchel: { at: [-0.29, 0.24, 0.02], size: 0.85 },
  shovel: { at: [0.35, 0.57, 0.35], tilt: -0.42, turn: 0.1 },
  blanket: { at: [0, 0.1, 0.23] },
  mug: { at: [0.05, 0.28, 0.35], turn: 0.5 },
  lamp: { at: [0.36, 0.45, 0.16] },
  paper: { at: [0, 0.2, 0.42] },
  frame: { at: [0, 0.29, 0.34], tilt: -0.1, size: 0.78 },
  tin: { at: [-0.39, 0.42, 0.05], size: 1.1 },
  key: { at: [0.3, 0.33, 0.24], lean: -0.2 },
  coin: { at: [0.1, 0.12, 0.38], turn: 0.2 },
  bond: { at: [0, 0.27, 0.42] },
};

/** The heads of toys were cut from different trees. */
export const WOODS = ["#fff6e6", "#ffe2bd", "#f2c08c", "#d9a478", "#b98260"] as const;

export interface Looks {
  color: THREE.Color;
  wood: THREE.Color;
  hat: HatId | null;
  hatColor: THREE.Color;
  propColor: THREE.Color;
  size: number;
}

const WHITE = new THREE.Color("#fff");
/** Under an entrance it has to be lowered. */
const POLE_LOWERED = 0.55;
const FLAME = new THREE.Color(5.2, 3.1, 1.1);
const euler = new THREE.Euler(0, 0, 0, "YXZ");
const turn = new THREE.Quaternion();
const place = new THREE.Vector3();
const size = new THREE.Vector3();
/** A matrix from a place, three angles and a size. */
export function posed(into: THREE.Matrix4, x: number, y: number, z: number, { tilt = 0, turn: yaw = 0, lean = 0, size: scale = 1 }: { tilt?: number; turn?: number; lean?: number; size?: number | readonly [number, number, number] } = {}): THREE.Matrix4 {
  if (typeof scale === "number") size.setScalar(scale);
  else size.set(...scale);
  return into.compose(place.set(x, y, z), turn.setFromEuler(euler.set(tilt, yaw, lean)), size);
}

/** Everybody and everything that life draws. One owner writes every matrix, once a frame. */
export class Troupe {
  readonly group = new THREE.Group();
  private readonly crowds = new Map<BodyId, Crowd>();
  private readonly isPlain: boolean;

  static async load(ids: Iterable<BodyId>, isPlain: boolean): Promise<Troupe> {
    const troupe = new Troupe(isPlain);
    await troupe.want(ids);
    return troupe;
  }
  private constructor(isPlain: boolean) {
    this.isPlain = isPlain;
  }
  /** Has these ready too. Before the ride starts, or a shader is made on the way. */
  async want(ids: Iterable<BodyId>): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.crowds.has(id) && !(this.isPlain && id === "puff"));
    for (const [i, shape] of (await Promise.all(missing.map(loadShape))).entries()) {
      const id = missing[i]!;
      if (this.crowds.has(id)) continue;
      const crowd = new Crowd({ parts: shape.parts.map(({ geometry, material }) => ({ geometry, material: movingMaterial(material) })) }, 16, !this.isPlain && SHADOWED.has(id));
      for (const mesh of crowd.meshes) mesh.receiveShadow = id !== "contact" && id !== "flame";
      this.crowds.set(id, crowd);
      this.group.add(crowd.group);
    }
  }
  begin(): void {
    for (const crowd of this.crowds.values()) crowd.begin();
  }
  end(): void {
    for (const crowd of this.crowds.values()) crowd.end();
  }
  add(id: BodyId, matrix: THREE.Matrix4, color: THREE.Color = WHITE): void {
    this.crowds.get(id)?.add(matrix, color);
  }
  /** Something dark on the floor under a thing this wide. */
  addContact(x: number, z: number, width: number, long = width): void {
    if (Math.abs(x) > 0.95) this.add("contact", posed(spare, x, 0.078, z, { size: [width, 1, long] }));
  }

  private readonly pose: Pose = atRest();
  private readonly root = new THREE.Matrix4();
  private readonly head = new THREE.Matrix4();
  private readonly part = new THREE.Matrix4();
  /** `gazeAt` is what its head turns to, as far as it cares. */
  draw(toy: Toy, looks: Looks, { gazeAt, attention, dt }: { gazeAt: Point; attention: number; dt: number }): void {
    const { beat, time } = toy.shown;
    const now = pose(toy.doing, toy.isWaving ? WAVING : beat, time, toy.isMoving, this.pose);
    if (toy.cheerIn < 0 && toy.cheerIn > -CHEER_SECONDS) now.up += Math.sin((-toy.cheerIn / CHEER_SECONDS) * Math.PI) * 0.26;
    const { height, body } = toy.data;
    const tall = looks.size * height;
    const yaw = toy.yaw + now.turn;
    // As much of it as there was before.
    const width = 1 / Math.sqrt(1 + now.stretch);
    posed(this.root, toy.x, toy.y + now.up * tall, toy.z, { tilt: now.tilt, turn: yaw, lean: now.lean, size: [tall * width, tall * (1 + now.stretch), tall * width] });
    if (toy.perch === 0) this.addContact(toy.x, toy.z, (body === "elephant" ? 1.1 : body === "rat" ? 1.1 : 0.78) * tall * (1 - Math.min(0.5, now.up)));
    if (body !== "peg") return this.add(body, this.root);
    this.add("body", this.root, looks.color);

    const cares = Math.max(attention, now.attention) * (toy.doing === "fall" ? 0 : 1);
    const [dx, dz] = [gazeAt.x - toy.x, gazeAt.z - toy.z];
    const away = Math.atan2(dx, dz) - yaw;
    const { gaze } = toy;
    gaze.turn = approach(gaze.turn, cares * clamp(Math.atan2(Math.sin(away), Math.cos(away)), -2.2, 2.2), 9, dt);
    gaze.nod = approach(gaze.nod, cares * clamp(-Math.atan2(gazeAt.y - toy.y - tall * 0.7, Math.hypot(dx, dz)), -0.6, 0.7), 9, dt);
    this.head.multiplyMatrices(this.root, posed(spare, 0, NECK, 0, { tilt: now.nod + gaze.nod, turn: gaze.turn, lean: now.tip }));
    this.add("as" in beat && beat.as === "sleep" && toy.doing === "duty" && !toy.isMoving ? "headAsleep" : "head", this.head, looks.wood);
    if (looks.hat) this.add(looks.hat, this.part.multiplyMatrices(this.head, posed(spare, 0, now.hatUp, now.hatUp * 0.7, { tilt: now.hatTilt })), looks.hatColor);
    if (toy.prop === "pole" && toy.isMoving) now.propTilt += POLE_LOWERED;
    if (toy.prop) this.drawProp(toy.prop, looks, toy.side);
    if (toy.extra) this.drawProp(toy.extra, looks, toy.side);
  }
  private drawProp(prop: PropId, looks: Looks, hand: -1 | 1): void {
    const now = this.pose;
    const { at, tilt = 0, turn: yaw = 0, lean = 0, size: scale = 1, isOnHead } = GRIPS[prop];
    const [x, y, z] = at;
    // On the head it stays level, but goes along with a hop.
    posed(spare, x * hand + (isOnHead ? 0 : Math.sin(now.propTurn) * z * 0.6), y + now.propUp, z + now.propOut, { tilt: tilt + now.propTilt, turn: yaw * hand + now.propTurn, lean: lean * hand, size: scale });
    this.part.multiplyMatrices(this.root, spare);
    this.add(prop, this.part, looks.propColor);
    if (prop === "pole" || prop === "lamp") this.add("flame", this.part.multiply(prop === "pole" ? POLE_FLAME : LAMP_FLAME), FLAME);
  }
  dispose(): void {
    for (const crowd of this.crowds.values()) crowd.dispose();
  }
}
const WAVING = { do: "work", as: "wave", seconds: Infinity } as const;
const CHEER_SECONDS = 0.45;
const spare = new THREE.Matrix4();
const POLE_FLAME = new THREE.Matrix4().makeScale(0.62, 0.74, 0.62).setPosition(0, 1.93, 0);
const LAMP_FLAME = new THREE.Matrix4().makeScale(0.42, 0.55, 0.42).setPosition(0, -0.24, 0);
