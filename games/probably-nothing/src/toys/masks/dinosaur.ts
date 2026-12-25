import { smoothstep } from "../../engine/math.ts";
import { PAINT } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench, thatDoes, WHITE } from "./mask-bench.ts";

const CLAY = "#8cc152";
const DARK = "#6ea33c";
/** A fat lump of clay on a paper plate, with thumbs all over it. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  mask.drum(0.095, 0.087, 0.009, "#f6ead0", [0, 0.0955, 0.044], { tilt: Math.PI / 2, sides: 26 });
  mask.of("matt");
  // Five horns of five sizes.
  for (const [x, y, size, lean] of [[-0.066, 0.13, 0.017, 0.7], [-0.037, 0.15, 0.025, 0.35], [0, 0.156, 0.019, 0], [0.037, 0.152, 0.029, -0.32], [0.069, 0.13, 0.021, -0.7]] as const) mask.ball([size * 0.62, size, size * 0.6], "#ffe2a0", [x, y, 0.06], { lean, around: 10 });
  mask.ball([0.09, 0.07, 0.042], CLAY, [0, 0.088, 0.058], { around: 18 }).ball([0.074, 0.045, 0.045], CLAY, [0, 0.05, 0.068], { around: 16 });
  // The nose is for pressing.
  mask.ball([0.034, 0.022, 0.026], "#a4d56a", [0, 0.055, 0.104], { around: 14 });
  for (const side of [-1, 1]) mask.ball([0.0038, 0.0048, 0.003], DARK, [side * 0.012, 0.062, 0.1275], { around: 6 });
  for (const [x, y, z, turn] of [[-0.056, 0.108, 0.088, -0.5], [0.063, 0.1, 0.086, 0.55], [-0.06, 0.036, 0.094, -0.6], [0.026, 0.128, 0.087, 0.2]] as const) for (const r of [0.0105, 0.0055]) mask.ring(r, 0.0014, DARK, [x, y, z + 0.002], { turn, tilt: y > 0.09 ? -0.45 : 0.1, sides: 9 });
  mask.of("paint");
  // Two buttons that don't match, with a shine on them.
  for (const [x, size, color] of [[-0.036, 0.0185, INK], [0.036, 0.0165, "#3b2a52"]] as const) mask.ball([size, size, size * 0.4], color, [x, 0.083, 0.099], { around: 14, turn: x * 6 }).ball([size * 0.36, size * 0.36, 0.002], "#fff", [x - size * 0.3 + x * 0.02, 0.083 + size * 0.38, 0.1065], { around: 7 });
  mask.smile([0, 0.037, 0.1115], 0.026, "#3f6b25", 0.003).slab([0.0125, 0.014, 0.006], WHITE, [0.011, 0.0105, 0.112], { lean: 0.08 }, 0.0028);
  mask.rosy(0.105, { apart: 0.102, y: 0.05 });
  // A real leaf.
  mask.ball([0.012, 0.026, 0.003], "#3c8f4e", [-0.072, 0.158, 0.075], { lean: 0.6, around: 9 }).string([[-0.058, 0.136, 0.074], [-0.072, 0.16, 0.079], [-0.082, 0.176, 0.078]], 0.0014, PAINT.yellow, 5);
  const group = await mask.glue();
  // Flat at once, and out again slowly.
  return thatDoes(group, isStill, 2.6, (t) => {
    const flat = t === 0 ? 0 : Math.min(1, t * 26) * (1 - smoothstep(0.35, 1, t));
    group.scale.set(1 + flat * 0.22, 1 - flat * 0.3, 1 - flat * 0.68);
  });
};
