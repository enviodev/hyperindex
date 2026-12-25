import * as THREE from "three";
import { board, cord, cutOut, plain, put, tapered, turned, type Workbench } from "../world/workshop.ts";

// The one thing that says what a doll does in the community of its year: large, plain, and nobody's mark.
// What is worn on a head is from where the head sits on the body, and what is worn on a body from its feet, for a doll a metre tall.

export type WornId = "headlamp" | "whiteHat" | "catCap" | "strawHat" | "diamondMitten" | "minersHelmet" | "guardsHelmet" | "hood" | "hoodCords" | "magnifier" | "dogCap" | "pencil" | "gown";

const TAU = Math.PI * 2;
/** The middle of the head. */
const Y = 0.2;
const [NAVY, RED, LAMP, YELLOW, WHITE, CREAM, GOLD] = ["#46538f", "#e2604e", "#fff3b0", "#f5b92e", "#fffdf6", "#fff0d8", "#f2b93c"] as const;
type Outline = readonly (readonly [out: number, up: number])[];
const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep]: readonly [number, number, number], round = 18) => put(plain(new THREE.SphereGeometry(radius, round, Math.round(round * 0.7)).scale(wide, high, deep), 0.4), x, y, z);
const ring = (radius: number, thick: number, y: number) => plain(new THREE.TorusGeometry(radius, thick, 8, 28).rotateX(Math.PI / 2).translate(0, y, 0), 0.4);
/** From its lower end up, or it is inside out. */
const spun = (outline: Outline, [from, along]: readonly [number, number] = [0, TAU]) => plain(new THREE.LatheGeometry((outline[0]![1] > outline.at(-1)![1] ? [...outline].reverse() : outline).map(([x, y]) => new THREE.Vector2(x, y)), Math.ceil((along / TAU) * 28), from, along), 0.5);
const dome = (radius: number, down: number) => plain(new THREE.SphereGeometry(radius, 26, 10, 0, TAU, 0, down).translate(0, Y, 0), 0.5);
/** A lamp on the front of a head. */
const lamp = (bench: Workbench, radius: number, y: number, rim: string) =>
  bench.add("gloss", put(turned(radius, radius * 0.86, 0.1, 22, 0.02), 0, y, 0.25, { tilt: Math.PI / 2 - 0.12 }), rim).add("gloss", put(turned(radius * 0.77, radius * 0.77, 0.03, 22, 0.012), 0, y + 0.006, 0.302, { tilt: Math.PI / 2 - 0.12 }), LAMP);
/** A knitted cap down to the forehead, with a thick edge. */
const knitted = (bench: Workbench, color: string, edge: string) => bench.add("knit", dome(0.278, 1.22), color).add("knit", ring(0.262, 0.036, Y + 0.095), edge);

function ear(wide: number, high: number): THREE.Shape {
  return new THREE.Shape().moveTo(-wide, 0).quadraticCurveTo(-wide * 0.8, high * 0.75, 0, high).quadraticCurveTo(wide * 0.8, high * 0.75, wide, 0).closePath() as THREE.Shape;
}
/** A stone with a table, a crown and a point, every facet flat. */
function stone(bench: Workbench, size: number, at: readonly [number, number, number], lean: number): void {
  const ICE = ["#e9fbff", "#a9e2f7", "#c9f1fd", "#7fcdee", "#ffffff", "#93d8f3"] as const;
  const sides = 8;
  const corner = (out: number, up: number, i: number): THREE.Vector3 => new THREE.Vector3(Math.cos((i / sides) * TAU) * out, up, Math.sin((i / sides) * TAU) * out).multiplyScalar(size);
  const facet = (corners: readonly THREE.Vector3[], color: string) => {
    const geometry = new THREE.BufferGeometry().setFromPoints([...corners]);
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(6), 2));
    geometry.computeVertexNormals();
    bench.add("gloss", put(plain(geometry, 0.3), ...at, { lean }), color);
  };
  const [top, tip] = [corner(0, 0.5, 0), corner(0, -0.9, 0)];
  for (let i = 0; i < sides; i++) {
    const [table, tableNext, girdle, girdleNext] = [corner(0.58, 0.5, i), corner(0.58, 0.5, i + 1), corner(1, 0.12, i), corner(1, 0.12, i + 1)];
    facet([top, tableNext, table], "#ffffff");
    facet([table, tableNext, girdle], ICE[i % 6]!);
    facet([tableNext, girdleNext, girdle], ICE[(i * 3 + 1) % 6]!);
    facet([girdle, girdleNext, tip], ICE[(i * 2 + 3) % 6]!);
  }
}
/** Nearly a metre long, with its point at the origin and its rubber up. */
export function pencil(bench: Workbench, color: string): Workbench {
  bench.add("gloss", put(turned(0.018, 0.002, 0.05, 6, 0.0005), 0, 0.025, 0), "#3d3a52").add("wood", put(turned(0.05, 0.018, 0.1, 6, 0.002), 0, 0.1, 0));
  bench.add("gloss", put(turned(0.05, 0.05, 0.55, 6, 0.004), 0, 0.425, 0), color).add("gloss", put(turned(0.054, 0.054, 0.06, 16, 0.006), 0, 0.73, 0), "#c9d3df");
  return bench.add("gloss", put(turned(0.048, 0.05, 0.08, 16, 0.02), 0, 0.8, 0), "#f0909c");
}

export const WORN: Record<WornId, (bench: Workbench) => void> = {
  /** Mines at home. */
  headlamp: (bench) => {
    bench.add("felt", ring(0.236, 0.032, Y + 0.13), NAVY);
    lamp(bench, 0.14, Y + 0.17, RED);
  },
  /** Breaks in to rescue. A ribbon would make a sun hat of it. */
  whiteHat: (bench) => {
    bench.add("felt", spun([[0, Y + 0.36], [0.1, Y + 0.35], [0.16, Y + 0.32], [0.2, Y + 0.26], [0.228, Y + 0.17], [0.24, Y + 0.12], [0.3, Y + 0.105], [0.35, Y + 0.08], [0.36, Y + 0.065], [0.345, Y + 0.055], [0.3, Y + 0.075], [0.2, Y + 0.09]]), WHITE);
    bench.add("felt", spun([[0.244, Y + 0.115], [0.252, Y + 0.13], [0.24, Y + 0.18], [0.224, Y + 0.185]]), WHITE);
  },
  /** Collects cats. As cream as they are: a pink one with ears was the sign of a march that year. */
  catCap: (bench) => {
    knitted(bench, CREAM, "#fffaf2");
    for (const side of [-1, 1]) bench.add("knit", put(cutOut(ear(0.115, 0.22), 0.07, 0.025), side * 0.155, Y + 0.19, -0.035, { lean: -side * 0.42 }), CREAM).add("felt", put(cutOut(ear(0.07, 0.14), 0.02, 0.006), side * 0.158, Y + 0.2, 0.03, { lean: -side * 0.42 }), "#f2b3b0");
  },
  /** Farms money. Low, or it hides what grows. */
  strawHat: (bench) => {
    bench.add("felt", spun([[0, Y + 0.33], [0.13, Y + 0.32], [0.2, Y + 0.27], [0.225, Y + 0.12], [0.3, Y + 0.1], [0.355, Y + 0.065], [0.36, Y + 0.05], [0.345, Y + 0.045], [0.28, Y + 0.075], [0.2, Y + 0.08]]), "#f3cf74");
    bench.add("felt", ring(0.352, 0.014, Y + 0.057), "#d9a848").add("felt", ring(0.29, 0.008, Y + 0.105), "#d9a848");
    bench.add("felt", spun([[0.23, Y + 0.115], [0.238, Y + 0.13], [0.228, Y + 0.2], [0.21, Y + 0.2]]), "#d2523f");
  },
  /** Won't let go. It is round the end of an arm, which is the origin, with its cuff up. */
  diamondMitten: (bench) => {
    bench.add("plush", put(turned(0.095, 0.105, 0.08, 18, 0.03), 0, 0.075, 0), "#fff6f0");
    stone(bench, 0.225, [0, -0.04, 0], 0);
    stone(bench, 0.11, [0.21, 0.05, 0.03], -0.9);
  },
  /** Rig's. */
  minersHelmet: (bench) => {
    bench.add("gloss", dome(0.288, 1.2), YELLOW).add("gloss", put(turned(0.34, 0.34, 0.03, 28, 0.01), 0, Y + 0.105, 0.015), YELLOW).add("gloss", put(board(0.06, 0.05, 0.4, 0.02), 0, Y + 0.28, -0.01), YELLOW);
    lamp(bench, 0.095, Y + 0.2, "#7d6a8a");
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
  /** Builds it. Light and open, so that nobody takes them for a burglar. It has the colour of the coat. */
  hood: (bench) => {
    bench.add("felt", plain(new THREE.SphereGeometry(0.31, 28, 16, 0, TAU, 1, Math.PI - 1).rotateX(Math.PI / 2), 0.5).translate(0, Y, -0.015));
    bench.add("felt", tapered([[0, Y + 0.22, -0.16], [0, Y + 0.31, -0.24], [0, Y + 0.3, -0.33]], 0.13, 0.04, { along: 8, sides: 12 })).add("felt", ball(0.04, 0, Y + 0.3, -0.33, [1, 1, 1], 10));
    bench.add("felt", plain(new THREE.TorusGeometry(0.266, 0.03, 9, 34), 0.4).translate(0, Y, 0.14), "#c4ecd2");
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
  /** From any wardrobe. For whoever is up at night. */
  gown: (bench) => {
    bench.add("plush", spun([[0.262, 0.045], [0.285, 0.03], [0.292, 0.08], [0.272, 0.25], [0.245, 0.37], [0.2, 0.46]]));
    for (const side of [-1, 1]) bench.add("plush", tapered([[side * 0.12, 0.5, -0.1], [side * 0.17, 0.475, 0.06], [side * 0.115, 0.4, 0.22], [side * 0.035, 0.26, 0.285]], 0.05, 0.036, { along: 16, sides: 9 }), CREAM).add("plush", tapered([[0, 0.235, 0.3], [side * 0.06, 0.18, 0.315], [side * 0.075, 0.1, 0.315]], 0.022, 0.026, { along: 8, sides: 8 }), CREAM);
    bench.add("plush", ring(0.277, 0.024, 0.235), CREAM);
  },
};
