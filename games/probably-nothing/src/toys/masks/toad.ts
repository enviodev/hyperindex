import type { MakeToy } from "../toy-model.ts";
import { INK, MaskBench, thatNods, WHITE } from "./mask-bench.ts";

const SPONGE = "#7fc657";
const HOLE = "#5aa03b";
/** Cut out of a fat washing-up sponge. Its eyes are ping-pong balls, and look different ways. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench).of("felt");
  mask.slab([0.192, 0.128, 0.058], SPONGE, [0, 0.066, 0.058], {}, 0.026);
  // The rough side is underneath.
  mask.slab([0.186, 0.02, 0.056], "#e9c63f", [0, 0.0115, 0.057], {}, 0.009);
  mask.of("paint");
  for (const [x, y, size] of [[-0.078, 0.092, 0.006], [0.081, 0.078, 0.007], [-0.062, 0.104, 0.004], [0.004, 0.1, 0.006], [0.062, 0.03, 0.005], [-0.04, 0.026, 0.0055], [0.018, 0.112, 0.004], [0.03, 0.022, 0.004]] as const) mask.ball([size, size * 0.86, 0.002], HOLE, [x, y, 0.0865], { around: 8 });
  for (const [x, look, up] of [[-0.047, -0.42, 0.2], [0.047, 0.5, -0.1]] as const) {
    mask.ball(0.034, SPONGE, [x, 0.127, 0.05], { around: 14 }).ball(0.03, WHITE, [x, 0.131, 0.062], { around: 16 });
    const [px, py] = [x + look * 0.024, 0.131 + up * 0.024];
    mask.ball([0.0125, 0.0135, 0.006], INK, [px, py, 0.088], { around: 11, turn: look * 0.8 }).ball([0.0042, 0.0042, 0.002], "#fff", [px - 0.004, py + 0.006, 0.0935], { around: 6 });
  }
  // Cut open from one side to the other.
  mask.string([[-0.074, 0.066, 0.086], [-0.045, 0.05, 0.0885], [0, 0.0445, 0.0885], [0.045, 0.05, 0.0885], [0.076, 0.068, 0.086]], 0.0036, "#2f5a22", 14);
  mask.rosy(0.0865, { apart: 0.15, y: 0.05, size: 0.012 });
  return thatNods(await mask.glue(), isStill);
};
