import * as THREE from "three";
import { board, cord, cutOut, plain, put, tapered, turned, type Workbench } from "../world/workshop.ts";

// The one thing that says what a doll does in the community of its year: large, plain, and nobody's mark.
// What is worn on a head is from where the head sits on the body, and what is worn on a body from its feet, for a doll a metre tall.

export type WornId = "whiteHat" | "catCap" | "strawHat" | "diamondMitten" | "minersHelmet" | "guardsHelmet" | "hood" | "hoodCords" | "magnifier" | "dogCap" | "pencil" | "gown";

const TAU = Math.PI * 2;
/** The middle of the head. */
const Y = 0.2;
// No lighter: in a sunbeam a white cloth is one glowing patch, without its creases.
const [RED, YELLOW, WHITE, CREAM, GOLD] = ["#e2604e", "#f5b92e", "#dcd4c8", "#e2c8a2", "#f2b93c"] as const;
type Outline = readonly (readonly [out: number, up: number])[];
const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep]: readonly [number, number, number], round = 18) => put(plain(new THREE.SphereGeometry(radius, round, Math.round(round * 0.7)).scale(wide, high, deep), 0.4), x, y, z);
const ring = (radius: number, thick: number, y: number) => plain(new THREE.TorusGeometry(radius, thick, 8, 28).rotateX(Math.PI / 2).translate(0, y, 0), 0.4);
/** From its lower end up, or it is inside out. */
const spun = (outline: Outline, [from, along]: readonly [number, number] = [0, TAU]) => plain(new THREE.LatheGeometry((outline[0]![1] > outline.at(-1)![1] ? [...outline].reverse() : outline).map(([x, y]) => new THREE.Vector2(x, y)), Math.ceil((along / TAU) * 28), from, along), 0.5);
const dome = (radius: number, down: number) => plain(new THREE.SphereGeometry(radius, 26, 10, 0, TAU, 0, down).translate(0, Y, 0), 0.5);
/** A knitted cap down to the forehead, with a thick edge. */
const knitted = (bench: Workbench, color: string, edge: string) => bench.add("knit", dome(0.278, 1.22), color).add("knit", ring(0.262, 0.036, Y + 0.095), edge);

function ear(wide: number, high: number): THREE.Shape {
  return new THREE.Shape().moveTo(-wide, 0).quadraticCurveTo(-wide * 0.8, high * 0.75, 0, high).quadraticCurveTo(wide * 0.8, high * 0.75, wide, 0).closePath() as THREE.Shape;
}
/** From its top down. Turned round a head, longer than it is wide, creased along the top, pinched at the front, its brim up at the back and down at the front. */
function feltHat(outline: Outline): THREE.BufferGeometry {
  const hat = new THREE.LatheGeometry([...outline].reverse().map(([x, y]) => new THREE.Vector2(x, y)), 36);
  const position = hat.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const crown = Math.max(0, y - 0.2) / 0.2, brim = Math.max(0, Math.hypot(x, z) - 0.25) / 0.125;
    position.setXYZ(i, x * (1 - crown * (0.12 + Math.max(0, z) * 1.6)), Y + y - (y > 0.3 ? 0.065 * Math.exp(-((x / 0.055) ** 2)) : 0) - (z / 0.375) * (z > 0 ? 0.02 : 0.055) * brim, z * 1.06);
  }
  hat.computeVertexNormals();
  return plain(hat, 0.5);
}
/** A lump of ice, every facet flat and of its own blue. */
function ice(bench: Workbench, [wide, high, deep]: readonly [number, number, number], [x, y, z]: readonly [number, number, number], lean = 0): void {
  const BLUES = ["#8fe0ff", "#2fa4ec", "#5cc4f8", "#1f86d8", "#b4ecff", "#46b4f2"] as const;
  const corners = new THREE.IcosahedronGeometry(1, 1).getAttribute("position");
  for (let i = 0; i < corners.count; i += 3) {
    const facet = new THREE.BufferGeometry().setFromPoints([0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(corners, i + k).multiply(new THREE.Vector3(wide, high, deep))));
    facet.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(6), 2));
    facet.computeVertexNormals();
    bench.add("gloss", put(plain(facet, 0.3), x, y, z, { lean }), BLUES[((i / 3) * 5 + (i % 7)) % 6]!);
  }
}
/** Four points, as on a drawing of something that sparkles. */
function sparkle(size: number): THREE.Shape {
  const star = new THREE.Shape().moveTo(0, size);
  let from: readonly [number, number] = [0, size];
  for (const [x, y] of [[size, 0], [0, -size], [-size, 0], [0, size]] as const) star.quadraticCurveTo((from[0] + x) * 0.2, (from[1] + y) * 0.2, x, y), (from = [x, y]);
  return star;
}
/** Nearly a metre long, with its point at the origin and its rubber up. */
export function pencil(bench: Workbench, color: string): Workbench {
  bench.add("gloss", put(turned(0.018, 0.002, 0.05, 6, 0.0005), 0, 0.025, 0), "#3d3a52").add("wood", put(turned(0.05, 0.018, 0.1, 6, 0.002), 0, 0.1, 0));
  bench.add("gloss", put(turned(0.05, 0.05, 0.55, 6, 0.004), 0, 0.425, 0), color).add("gloss", put(turned(0.054, 0.054, 0.06, 16, 0.006), 0, 0.73, 0), "#c9d3df");
  return bench.add("gloss", put(turned(0.048, 0.05, 0.08, 16, 0.02), 0, 0.8, 0), "#f0909c");
}

export const WORN: Record<WornId, (bench: Workbench) => void> = {
  /** Breaks in to rescue. Soft, with a crease along its crown: a round one is what explorers wore in the colonies. */
  whiteHat: (bench) => {
    bench.add("felt", feltHat([[0, 0.37], [0.03, 0.37], [0.06, 0.37], [0.09, 0.37], [0.12, 0.367], [0.15, 0.355], [0.175, 0.33], [0.192, 0.29], [0.21, 0.23], [0.232, 0.16], [0.24, 0.11], [0.3, 0.1], [0.35, 0.095], [0.375, 0.09], [0.375, 0.075], [0.35, 0.07], [0.29, 0.075], [0.2, 0.085]]), WHITE);
    bench.add("felt", feltHat([[0.21, 0.195], [0.238, 0.19], [0.252, 0.15], [0.254, 0.108]]), "#9d93b8");
  },
  /** Collects cats. As cream as they are: a pink one with ears was the sign of a march that year. */
  catCap: (bench) => {
    knitted(bench, CREAM, "#cfa877");
    for (const side of [-1, 1]) bench.add("knit", put(cutOut(ear(0.115, 0.22), 0.07, 0.025), side * 0.155, Y + 0.19, -0.035, { lean: -side * 0.42 }), CREAM).add("felt", put(cutOut(ear(0.07, 0.14), 0.02, 0.006), side * 0.158, Y + 0.2, 0.03, { lean: -side * 0.42 }), "#f2b3b0");
  },
  /** Farms money. Low, or it hides what grows. */
  strawHat: (bench) => {
    bench.add("felt", spun([[0, Y + 0.33], [0.13, Y + 0.32], [0.2, Y + 0.27], [0.225, Y + 0.12], [0.3, Y + 0.1], [0.355, Y + 0.065], [0.36, Y + 0.05], [0.345, Y + 0.045], [0.28, Y + 0.075], [0.2, Y + 0.08]]), "#b47f2c");
    bench.add("felt", ring(0.352, 0.014, Y + 0.057), "#8f5f1f").add("felt", ring(0.29, 0.008, Y + 0.105), "#8f5f1f");
    bench.add("felt", spun([[0.23, Y + 0.115], [0.238, Y + 0.13], [0.228, Y + 0.2], [0.21, Y + 0.2]]), "#a83629");
  },
  /** Won't let go. It is round the end of an arm, which is the origin, with its cuff up. A palm and a thumb, or it is a kite. */
  diamondMitten: (bench) => {
    bench.add("plush", put(plain(new THREE.TorusGeometry(0.1, 0.055, 10, 22).rotateX(Math.PI / 2), 0.4), 0, 0.055, 0), "#fff6f0");
    ice(bench, [0.175, 0.22, 0.12], [0.015, -0.15, 0]);
    ice(bench, [0.075, 0.13, 0.075], [-0.17, -0.12, 0.02], -0.6);
    bench.add("felt", put(cutOut(sparkle(0.15), 0.02, 0.004), 0.03, -0.16, 0.125), "#ffffff");
  },
  /** Mines. */
  minersHelmet: (bench) => {
    bench.add("gloss", dome(0.288, 1.2), YELLOW).add("gloss", put(turned(0.34, 0.34, 0.03, 28, 0.01), 0, Y + 0.105, 0.015), YELLOW).add("gloss", put(board(0.06, 0.05, 0.4, 0.02), 0, Y + 0.28, -0.01), YELLOW);
    bench.add("gloss", put(turned(0.095, 0.082, 0.1, 22, 0.02), 0, Y + 0.2, 0.25, { tilt: Math.PI / 2 - 0.12 }), "#7d6a8a").add("gloss", put(turned(0.073, 0.073, 0.03, 22, 0.012), 0, Y + 0.206, 0.302, { tilt: Math.PI / 2 - 0.12 }), "#fff3b0");
  },
  /** Has left a coin, and keeps watch. A toy knight's, with its visor up, and of no country. */
  guardsHelmet: (bench) => {
    const [TIN, DARK] = ["#b9c6d8", "#7d8fb0"];
    bench.add("felt", plain(new THREE.SphereGeometry(0.292, 28, 16, 0, TAU, 1.12, Math.PI - 1.12).rotateX(Math.PI / 2).scale(1, 1.05, 1), 0.5).rotateX(-0.12).translate(0, Y + 0.012, 0), TIN);
    bench.add("felt", plain(new THREE.TorusGeometry(0.268, 0.018, 8, 32), 0.4).rotateX(-0.12).translate(0, Y - 0.002, 0.125), DARK);
    bench.add("felt", spun([[0.262, Y + 0.33], [0.292, Y + 0.32], [0.338, Y + 0.2], [0.345, Y + 0.135], [0.315, Y + 0.13]], [-1.15, 2.3]), DARK);
    for (const x of [-0.42, -0.14, 0.14, 0.42]) bench.add("felt", put(board(0.032, 0.115, 0.02, 0.009), Math.sin(x) * 0.33, Y + 0.225, Math.cos(x) * 0.33, { tilt: -0.36, turn: x }), "#3f4a6a");
    for (const side of [-1, 1]) bench.add("gold", put(turned(0.036, 0.036, 0.03, 14, 0.01), side * 0.315, Y + 0.06, 0.02, { lean: Math.PI / 2 }), "#f7cf7a");
  },
  /** Builds it. Its tip hangs at the back: one that stands up is an animal's ear. Light and open, so that nobody takes them for a burglar. It has the colour of the coat. */
  hood: (bench) => {
    bench.add("felt", plain(new THREE.SphereGeometry(0.31, 28, 16, 0, TAU, 1, Math.PI - 1).rotateX(Math.PI / 2), 0.5).translate(0, Y, -0.015));
    bench.add("felt", tapered([[0, Y + 0.12, -0.2], [0, Y + 0.13, -0.32], [0, Y + 0.02, -0.38]], 0.15, 0.04, { along: 8, sides: 12 })).add("felt", ball(0.04, 0, Y + 0.02, -0.38, [1, 1, 1], 10));
    bench.add("felt", plain(new THREE.TorusGeometry(0.268, 0.022, 9, 34), 0.4).translate(0, Y, 0.142), "#8fd0ae");
  },
  hoodCords: (bench) => {
    for (const side of [-1, 1]) bench.add("felt", cord([[side * 0.075, 0.47, 0.215], [side * 0.085, 0.4, 0.245], [side * 0.08, 0.3, 0.268]], 0.021), "#fff6e8").add("felt", ball(0.036, side * 0.08, 0.29, 0.27, [1, 1, 1], 10), "#fff6e8");
  },
  /** Looks strangers up. No glass in it: one sees the eye. The middle of the ring is at the origin. */
  magnifier: (bench) => {
    bench.add("gloss", plain(new THREE.TorusGeometry(0.2, 0.034, 9, 32), 0.4), GOLD).add("gloss", put(turned(0.04, 0.046, 0.3, 14, 0.012), 0, -0.37, 0), RED);
  },
  /** Came for the dog coins, and stayed to sweep. Its ears hang, which a cat's don't. */
  dogCap: (bench) => {
    knitted(bench, "#c98a52", CREAM).add("knit", ball(0.13, 0.075, Y + 0.165, 0.13, [1, 0.72, 0.9]), CREAM);
    for (const side of [-1, 1]) bench.add("knit", put(ball(0.11, 0, -0.14, 0, [0.95, 1.75, 0.5], 18), side * 0.235, Y + 0.2, 0.02, { lean: side * 0.3 }), "#8a5636");
  },
  /** Works in an office. */
  pencil: (bench) => void pencil(bench, "#f2c230"),
  /** From any wardrobe. For whoever is up at night. Its belt has the colour of the coat: a light one, tied, is a rope round somebody. */
  gown: (bench) => {
    bench.add("plush", spun([[0.262, 0.045], [0.285, 0.03], [0.292, 0.08], [0.272, 0.25], [0.245, 0.37], [0.2, 0.46]])).add("plush", ring(0.277, 0.024, 0.235));
    for (const side of [-1, 1]) bench.add("plush", tapered([[side * 0.12, 0.5, -0.1], [side * 0.17, 0.475, 0.06], [side * 0.12, 0.4, 0.2], [side * 0.045, 0.3, 0.255]], 0.066, 0.05, { along: 16, sides: 9 }), CREAM);
  },
};
