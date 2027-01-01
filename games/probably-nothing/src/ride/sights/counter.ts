import * as THREE from "three";
import { board, cutOut, Label, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import { cutTorus } from "./shapes.ts";

/** Of the front with the hatch in it: how large it is, and where the hole is. */
export const HATCH = { wide: 1.7, high: 2.3, hole: { wide: 1.12, high: 0.82, bottom: 0.92 } };
/** Metres that the hatch is closed in under its shelf: as low as somebody behind it reaches. */
const UNDER_SHELF = 0.36;
export interface CounterLook {
  wall: string;
  trim: string;
  /** In the board over the hatch, if there is one: a word or two. */
  sign?: string;
}
/** A shop that is only its front: a wall with a hatch, a shelf before it and an awning over it. Its back is at z = 0, and the hatch is dark inside. */
export async function counter({ wall, trim, sign }: CounterLook): Promise<THREE.Group> {
  const { wide, high, hole } = HATCH;
  const bench = new Workbench(`counter ${wall} ${sign}`);
  const front = roundedShape(wide, high, 0.09);
  const [x, bottom] = [hole.wide / 2, hole.bottom - high / 2];
  front.holes.push(new THREE.Path().moveTo(-x, bottom).lineTo(-x, bottom + hole.high).lineTo(x, bottom + hole.high).lineTo(x, bottom).closePath() as THREE.Path);
  bench.add("felt", cutOut(front, 0.12, 0.02).translate(0, high / 2, 0.08), wall).add("felt", put(board(wide - 0.1, high - 0.1, 0.05, 0.01), 0, high / 2, 0.03), "#584a72");
  bench.add("gloss", put(board(hole.wide + 0.26, 0.08, 0.34, 0.03), 0, hole.bottom - 0.03, 0.3), "#fff0d8");
  // Under the shelf it is closed: whoever stands in the hatch is rounder than the wall is thick.
  bench.add("felt", put(board(hole.wide + 0.1, UNDER_SHELF, 0.28, 0.03), 0, hole.bottom - 0.05 - UNDER_SHELF / 2, 0.31), wall);
  for (const side of [-1, 1]) bench.add("gloss", put(board(0.07, hole.high, 0.09, 0.02), side * (x + 0.02), hole.bottom + hole.high / 2, 0.2), "#fff0d8");
  // Stripes, with round ends that hang down.
  const stripes = 6;
  for (let i = 0; i < stripes; i++) {
    const across = ((i + 0.5) / stripes - 0.5) * (wide + 0.1);
    const color = i % 2 ? "#fff6e8" : trim;
    bench.add("felt", put(board((wide + 0.1) / stripes, 0.05, 0.52, 0.012), across, 1.94, 0.42, { tilt: 0.42 }), color).add("felt", put(turned((wide + 0.1) / stripes / 2, (wide + 0.1) / stripes / 2, 0.05, 16, 0.01), across, 1.83, 0.655, { tilt: Math.PI / 2 }), color);
  }
  const group = await bench.glue();
  if (sign) {
    const { mesh } = new Label([{ text: sign, size: 150 }], wide - 0.1, 0.3, { background: "#fff6df", ink: "#4a3a6a", border: trim }, 0.25);
    mesh.position.set(0, 2.2, 0.22);
    group.add(mesh);
  }
  return group;
}
/** For the hatch. Its upper edge is at the origin, so that it rolls down from there when it is made longer. */
export function shutter(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`shutter ${color}`);
  const { wide, high } = HATCH.hole;
  for (let i = 0; i < 7; i++) bench.add("gloss", put(board(wide - 0.02, high / 7, 0.05, 0.018), 0, -(i + 0.5) * (high / 7), 0), color);
  return bench.add("gloss", cutTorus(0.06, 0.018, Math.PI * 2).translate(0, -high + 0.02, 0.05), "#4a3a6a").glue();
}
