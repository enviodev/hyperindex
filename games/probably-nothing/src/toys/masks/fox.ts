import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench, WHITE } from "./mask-bench.ts";

const FUR = "#b8713a";
const DARK = "#8a4f27";
/** Round, brown and cream, on a paper plate. It asks. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench);
  // The plate, crimped round its edge.
  mask.of("card").drum(0.1, 0.092, 0.01, "#f6ead0", [0, 0.078, 0.05], { tilt: Math.PI / 2, sides: 28 });
  mask.of("felt");
  // One ear is higher than the other.
  for (const [x, y, lean, size] of [[-0.062, 0.146, 0.42, 1], [0.056, 0.166, -0.3, 1.1]] as const) {
    mask.ball([0.03 * size, 0.032 * size, 0.013], DARK, [x, y, 0.05], { lean, around: 14 }).ball([0.018 * size, 0.021 * size, 0.008], "#f2b7a4", [x, y - 0.002, 0.06], { lean, around: 12 });
  }
  mask.ball([0.088, 0.078, 0.036], FUR, [0, 0.08, 0.058], { around: 20 });
  // Cotton wool.
  for (const side of [-1, 1]) for (const [i, [x, y, r]] of ([[0.05, 0.04, 0.03], [0.072, 0.055, 0.022], [0.03, 0.028, 0.022]] as const).entries()) mask.puff(r, WHITE, [side * x, y, 0.078 - i * 0.003], i + side * 3);
  mask.ball([0.031, 0.024, 0.026], WHITE, [0, 0.043, 0.094], { around: 12 });
  mask.of("paint").ball([0.0125, 0.0095, 0.009], INK, [0, 0.055, 0.117], { around: 10 }).ball([0.004, 0.003, 0.002], "#fff", [-0.004, 0.0595, 0.1245], { around: 6 });
  mask.eyes({ z: 0.091, size: 0.0165, look: 0.35, up: 0.3, white: 1.34 });
  // Up in the middle: are you sure?
  for (const side of [-1, 1]) mask.slab([0.03, 0.0065, 0.006], "#5a3218", [side * 0.034, 0.098 + (side + 1) * 0.0035, 0.091], { lean: -side * 0.38 }, 0.003);
  // A mouth that goes up and down.
  mask.string([[-0.014, 0.033, 0.1155], [-0.006, 0.037, 0.118], [0.003, 0.032, 0.1185], [0.012, 0.036, 0.116]], 0.0019, INK, 8);
  return { group: await mask.glue() };
};
