import { PAINT } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench } from "./mask-bench.ts";

/** Made of egg boxes. She has a yam, and would like a lemon. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench).of("card");
  const HIDE = "#f7efe0";
  for (const side of [-1, 1]) {
    mask.ball([0.023, 0.0115, 0.009], HIDE, [side * 0.079, 0.112, 0.045], { lean: side * -0.22, around: 11 }).ball([0.015, 0.0065, 0.006], "#f5a9a4", [side * 0.08, 0.111, 0.0515], { lean: side * -0.22, around: 9 });
    mask.ball([0.0105, 0.02, 0.0105], PAINT.yellow, [side * 0.034, 0.158, 0.045], { lean: side * -0.3, around: 10 });
  }
  mask.ball([0.083, 0.074, 0.044], HIDE, [0, 0.086, 0.05], { around: 20 });
  // Brown paper, glued on.
  mask.ball([0.033, 0.036, 0.008], "#b27b45", [0.036, 0.094, 0.0835], { turn: 0.42, tilt: -0.3, lean: 0.3, around: 13 }).ball([0.017, 0.014, 0.008], "#b27b45", [-0.056, 0.125, 0.071], { turn: -0.6, tilt: -0.6, around: 10 });
  // Two cups of an egg box, for a nose.
  mask.ball([0.05, 0.03, 0.032], "#f7b3ac", [0, 0.042, 0.083], { around: 16 });
  mask.of("paint");
  for (const side of [-1, 1]) mask.ball([0.0075, 0.0055, 0.004], "#c4625f", [side * 0.02, 0.05, 0.1125], { around: 8 });
  mask.eyes({ z: 0.0945, size: 0.0155, white: 1.24, look: -0.25 });
  // Long felt eyelids.
  for (const side of [-1, 1]) for (const i of [0, 1, 2]) mask.chip([0.0032, 0.0115, 0.003], INK, [side * (0.037 + i * 0.0085), 0.0855 + (i === 1 ? 0.002 : -i * 0.0015), 0.0965], { lean: side * -(0.2 + i * 0.36) });
  // The yam goes in sideways.
  mask.of("matt").ball([0.041, 0.0135, 0.0135], "#c9683a", [0.012, 0.0235, 0.109], { lean: 0.12, around: 13 }).ball([0.0065, 0.0045, 0.0045], "#8f4a2c", [0.052, 0.0285, 0.109], { around: 7 });
  for (const [x, lean] of [[-0.012, 0.3], [0.008, -0.1], [0.027, 0.4]] as const) mask.chip([0.002, 0.012, 0.002], "#8f4a2c", [x, 0.0245 + x * 0.1, 0.1222], { lean });
  mask.of("gold").ball([0.0125, 0.0125, 0.0125], "#f0b93a", [-0.046, 0.0125, 0.068], { around: 10 }).of("paint").chip([0.0025, 0.009, 0.003], INK, [-0.046, 0.009, 0.0795]).ring(0.004, 0.0013, PAINT.red, [-0.046, 0.0275, 0.068], { sides: 8 });
  return { group: await mask.glue() };
};
