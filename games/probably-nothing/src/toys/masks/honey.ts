import * as THREE from "three";
import { PAINT, plain } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench, thatNods, WHITE } from "./mask-bench.ts";

const POT = "#e59a3c";
const HONEY = "#ffcf3d";
/** For the whole head. It said jam. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  const outline = [[0.05, 0], [0.076, 0.012], [0.094, 0.05], [0.096, 0.085], [0.084, 0.122], [0.07, 0.136]].map(([x, y]) => new THREE.Vector2(x, y));
  mask.add(plain(new THREE.LatheGeometry(new THREE.SplineCurve(outline).getPoints(8), 20)), POT, [0, 0, 0]);
  mask.drum(0.078, 0.078, 0.02, "#f3dfb4", [0, 0.144, 0], { sides: 26 }).ring(0.074, 0.007, "#d9b271", [0, 0.135, 0], { tilt: Math.PI / 2, sides: 26 });
  // Too full. It has run down, and further on one side.
  mask.ball([0.074, 0.02, 0.074], HONEY, [0, 0.15, 0], { around: 15 });
  for (const [angle, long, thick] of [[-0.75, 0.05, 0.015], [-0.32, 0.028, 0.013], [0.5, 0.072, 0.017], [1.05, 0.034, 0.013], [1.9, 0.05, 0.014], [2.9, 0.04, 0.015], [-1.6, 0.04, 0.014], [-2.4, 0.06, 0.014]] as const) {
    const run = (up: number, out: number) => [Math.sin(angle) * out, up, Math.cos(angle) * out] as const;
    mask.string([run(0.154, 0.07), run(0.138, 0.084), run(0.138 - long * 0.5, 0.092), run(0.138 - long, 0.097)], thick * 0.62, HONEY, 5).ball([thick * 0.8, thick, thick * 0.8], HONEY, run(0.138 - long, 0.095), { around: 7 });
  }
  mask.eyes({ z: 0.092, size: 0.0165, white: 1.3 }).smile([0, 0.046, 0.0945], 0.014).rosy(0.081, { apart: 0.112, y: 0.043 });
  // The label: something crossed out, and something better.
  mask.slab([0.064, 0.022, 0.004], WHITE, [0, 0.018, 0.0865], { tilt: 0.55, lean: -0.05 }, 0.002);
  for (const x of [-0.018, -0.006, 0.006, 0.018]) mask.chip([0.007, 0.0095, 0.002], "#8c6a4a", [x, 0.0185, 0.0892], { tilt: 0.55 });
  mask.chip([0.054, 0.0032, 0.0024], PAINT.red, [0, 0.0185, 0.0905], { tilt: 0.55, lean: 0.12 });
  // A bee, on a wire.
  mask.string([[0.03, 0.155, 0.02], [0.05, 0.175, 0.03], [0.066, 0.176, 0.036]], 0.0012, INK, 6);
  mask.ball([0.015, 0.0115, 0.0115], PAINT.yellow, [0.073, 0.176, 0.038], { around: 11 });
  for (const x of [0.069, 0.078]) mask.ring(0.0108, 0.0021, INK, [x, 0.176, 0.038], { turn: Math.PI / 2, sides: 9 });
  for (const lean of [-0.5, 0.5]) mask.ball([0.0065, 0.0105, 0.002], "#e6f4fa", [0.073 + lean * 0.012, 0.191, 0.036], { lean: -lean, around: 8 });
  mask.ball(0.0022, INK, [0.084, 0.179, 0.046], { around: 5 });
  return thatNods(await mask.glue(0.95), isStill);
};
