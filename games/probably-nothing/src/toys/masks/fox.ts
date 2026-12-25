import * as THREE from "three";
import { plain } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench, thatNods, WHITE } from "./mask-bench.ts";

const FUR = "#d07a34";
const DARK = "#8a4f27";
/** Round, brown and cream, on a paper plate. It asks. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  // The plate, a bit larger than the fox.
  mask.drum(0.09, 0.083, 0.01, "#fff2d6", [0, 0.0905, 0.046], { tilt: Math.PI / 2, sides: 28 });
  // One ear is higher than the other.
  for (const [x, y, lean, size] of [[-0.06, 0.143, 0.34, 0.96], [0.054, 0.154, -0.2, 1.06]] as const) {
    const up = (far: number, z: number) => [x - Math.sin(lean) * far * size, y + Math.cos(lean) * far * size, z] as const;
    mask.add(plain(new THREE.ConeGeometry(0.036 * size, 0.062 * size, 14).scale(1, 1, 0.42)), FUR, up(0, 0.054), { lean }).ball([0.0105 * size, 0.0125 * size, 0.009], DARK, up(0.0265, 0.054), { lean, around: 9 });
    mask.add(plain(new THREE.ConeGeometry(0.02 * size, 0.036 * size, 12).scale(1, 1, 0.42)), "#ffc4b0", up(-0.004, 0.0645), { lean });
  }
  mask.ball([0.086, 0.068, 0.036], FUR, [0, 0.088, 0.056], { around: 20 });
  // Cotton wool, in two fat tufts that come to a point outside.
  for (const side of [-1, 1]) {
    mask.ball([0.04, 0.031, 0.022], WHITE, [side * 0.046, 0.044, 0.078], { lean: side * 0.35, around: 14 });
    for (const [x, y, size] of [[0.078, 0.063, 0.02], [0.07, 0.041, 0.019], [0.05, 0.026, 0.0185]] as const) mask.ball([size, size * 0.8, size * 0.7], WHITE, [side * x, y, 0.074], { lean: side * 0.5, around: 10 });
  }
  // A long nose, for a paper plate.
  mask.ball([0.027, 0.02, 0.034], FUR, [0, 0.0555, 0.096], { around: 13 }).ball([0.024, 0.0135, 0.029], WHITE, [0, 0.0435, 0.098], { around: 12 });
  mask.ball([0.0115, 0.009, 0.009], INK, [0, 0.058, 0.1275], { around: 10 }).ball([0.0038, 0.003, 0.002], "#fff", [-0.0035, 0.062, 0.135], { around: 6 });
  mask.eyes({ z: 0.091, size: 0.0165, look: 0.35, up: 0.3, white: 1.34 });
  // Up in the middle: are you sure?
  for (const side of [-1, 1]) mask.slab([0.03, 0.0065, 0.006], "#5a3218", [side * 0.034, 0.098 + (side + 1) * 0.0035, 0.091], { lean: -side * 0.38 }, 0.003);
  // A mouth that goes up and down.
  mask.string([[-0.014, 0.031, 0.118], [-0.006, 0.0345, 0.1235], [0.003, 0.0305, 0.1245], [0.012, 0.034, 0.119]], 0.0018, INK, 8);
  return thatNods(await mask.glue(), isStill);
};
