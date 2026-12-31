import * as THREE from "three";
import { clamp } from "../engine/math.ts";

// ---- What the dust can draw ----

type Point = readonly [across: number, up: number];
type Stroke = readonly Point[];
/** Specks that draw. A beam has a few more, and those go on as if nothing were. */
export const DRAWING = 240;

const around = (from: number, to: number, at: (turn: number) => Point, steps = 48): Stroke => Array.from({ length: steps + 1 }, (_, i) => at(((from + ((to - from) * i) / steps) * Math.PI) / 180));
/** Narrower at the top. */
const EGG: readonly Stroke[] = [
  around(90, 450, (turn) => [Math.cos(turn) * (0.34 - Math.sin(turn) * 0.05), Math.sin(turn) * 0.5]),
  // It is about to begin.
  [[-0.33, 0.06], [-0.2, -0.05], [-0.1, 0.08], [0.02, -0.06], [0.12, 0.07], [0.22, -0.04], [0.33, 0.05]],
];
/** A rubber duck that swims to the left. */
const DUCK: readonly Stroke[] = [
  // Its back, from its neck to its tail, and its belly back to the front.
  [[-0.02, 0.09], [0.06, 0.01], [0.16, -0.02], [0.28, 0], [0.39, 0.07], [0.47, 0.13], [0.46, -0.02], [0.42, -0.18], [0.34, -0.33], [0.22, -0.44], [0.06, -0.49], [-0.1, -0.48], [-0.24, -0.41], [-0.33, -0.28], [-0.35, -0.14], [-0.31, -0.02], [-0.27, 0.05]],
  // Its head, and its beak.
  around(-60, 208, (turn) => [-0.17 + Math.cos(turn) * 0.215, 0.275 + Math.sin(turn) * 0.215]),
  [[-0.37, 0.31], [-0.5, 0.27], [-0.49, 0.21], [-0.35, 0.18]],
  // An eye, and a wing.
  around(0, 360, (turn) => [-0.23 + Math.cos(turn) * 0.022, 0.33 + Math.sin(turn) * 0.022], 8),
  [[0.02, -0.15], [0.1, -0.27], [0.22, -0.27], [0.32, -0.15]],
];

/** What is drawn, where its middle is in line space, and how tall it is. It stands across the line, in a beam that comes in from `side` of that hall. */
export interface DustPicture {
  /** As src/ride/hall-book.ts calls it. */
  what: string;
  ride: string;
  hall: number;
  side: -1 | 1;
  /** Metres into its hall of the hole that its light comes through. There may be several on that side. */
  hole: number;
  at: { x: number; y: number; into: number };
  metres: number;
  strokes: readonly Stroke[];
}
/**
 * On the way of the light from the middle of the hole, where nothing stands before them. The egg is about to begin, and two rides later there is a duck. Both halls are among the few in which it is quiet for long enough.
 * One with the same name again is another place for it: it comes once, at whichever the wagon is the right way from when it gets quiet.
 */
export const DUST_PICTURES: readonly DustPicture[] = [
  { what: "an egg in the dust", ride: "head", hall: 3, side: 1, hole: 8.45, at: { x: 1.2, y: 0.83, into: 6.6 }, metres: 0.9, strokes: EGG },
  { what: "a duck in the dust", ride: "morning", hall: 7, side: -1, hole: 5.85, at: { x: -0.9, y: 1.09, into: 6.2 }, metres: 0.95, strokes: DUCK },
  { what: "a duck in the dust", ride: "morning", hall: 7, side: -1, hole: 5.85, at: { x: -0.9, y: 1.09, into: 3.2 }, metres: 0.95, strokes: DUCK },
];

/** So many places along its lines, each as far from the next as any other, in metres from its middle. */
export function placesOf({ strokes, metres }: Pick<DustPicture, "strokes" | "metres">, count = DRAWING): THREE.Vector2[] {
  const lines = strokes.map((stroke) => stroke.map(([x, y]) => new THREE.Vector2(x, y).multiplyScalar(metres)));
  const lengthOf = (line: readonly THREE.Vector2[]) => line.slice(1).reduce((sum, point, i) => sum + point.distanceTo(line[i]!), 0);
  const step = lines.reduce((sum, line) => sum + lengthOf(line), 0) / count, places: THREE.Vector2[] = [];
  let next = step / 2;
  for (const line of lines) for (const [i, to] of line.slice(1).entries()) {
    const from = line[i]!, long = from.distanceTo(to);
    for (; next < long && places.length < count; next += step) places.push(from.clone().lerp(to, next / long));
    next -= long;
  }
  while (places.length < count) places.push(lines.at(-1)!.at(-1)!.clone());
  return places;
}

/** Seconds that it takes to come together, stands there and falls apart, and for whoever wants less motion: goes out, comes, stands there and so back. */
const TAKES = { gathers: 1.1, stands: 1.7, scatters: 0.8, still: { stands: 1.7, fades: 0.4 } } as const;
export const secondsOf = (isStill: boolean): number => (isStill ? TAKES.still.stands + 4 * TAKES.still.fades : TAKES.gathers + TAKES.stands + TAKES.scatters);
/** Until nothing of it stands any more. */
export const standsUntil = (isStill: boolean): number => (isStill ? TAKES.still.stands + 3 * TAKES.still.fades : TAKES.gathers + TAKES.stands);
/** How far its specks sink while they scatter, in metres. */
const SINKS = 0.35;
export interface Drawn {
  /** 0 to 1: how far the specks have come. */
  amount: number;
  /** 0 to 1: their share of light. */
  light: number;
  /** Metres that all of it has sunk. */
  sunk: number;
}
/** So many seconds after it began. Whoever wants less motion never sees a speck fly: they go out, and shine again somewhere else. */
export function drawnAt(seconds: number, isStill: boolean): Drawn {
  if (isStill) {
    const { stands, fades } = TAKES.still, half = fades + stands / 2 + fades, fromMiddle = Math.abs(seconds - half);
    const isThere = fromMiddle < stands / 2 + fades;
    return { amount: isThere ? 1 : 0, light: clamp(Math.abs(fromMiddle - stands / 2 - fades) / fades, 0, 1), sunk: 0 };
  }
  const { gathers, stands, scatters } = TAKES, goes = clamp((seconds - gathers - stands) / scatters, 0, 1);
  return goes > 0 ? { amount: 1 - goes, light: 1, sunk: SINKS * goes * goes } : { amount: clamp(seconds / gathers, 0, 1), light: 1, sunk: 0 };
}

// ---- What the shader is told ----

const shape = new THREE.DataTexture(new Float32Array(DRAWING * 4), DRAWING, 1, THREE.RGBAFormat, THREE.FloatType);
shape.needsUpdate = true;
/** `uPictureHole` is the place of its hole among those near the wagon, and less than 0 if there is no picture. `uPicture` is its middle and how far its specks have come, 0 to 1. `uPictureLight` is their share of light. */
export const dustPictureUniforms = { uPictureHole: { value: -1 }, uPicture: { value: new THREE.Vector4() }, uPictureLight: { value: 1 }, uPictureShape: { value: shape } };
export const DUST_PICTURE_GLSL = /* glsl */ `
uniform int uPictureHole;
uniform vec4 uPicture;
uniform float uPictureLight;
uniform sampler2D uPictureShape;
`;
export const dustPicture = {
  /** What will be drawn from now on. */
  choose(picture: DustPicture): void {
    const { data } = shape.image;
    for (const [i, { x, y }] of placesOf(picture).entries()) data!.set([x, y, 0, 0], i * 4);
    shape.needsUpdate = true;
  },
  show(hole: number, at: THREE.Vector3Like, amount: number, light: number): void {
    dustPictureUniforms.uPictureHole.value = hole;
    dustPictureUniforms.uPicture.value.set(at.x, at.y, at.z, amount);
    dustPictureUniforms.uPictureLight.value = light;
  },
  clear(): void {
    this.show(-1, { x: 0, y: 0, z: 0 }, 0, 1);
  },
};
