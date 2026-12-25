import { PAINT } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatNods, WHITE } from "./mask-bench.ts";

/** A small round mirror on a string, for whoever doesn't want a mask: their own face is in it. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  mask.drum(0.066, 0.066, 0.016, PAINT.yellow, [0, 0.066, 0], { tilt: Math.PI / 2, sides: 36 }).ring(0.06, 0.0075, PAINT.orange, [0, 0.066, 0.007], { sides: 36 });
  mask.of("gloss").drum(0.054, 0.054, 0.004, "#bfe3ea", [0, 0.066, 0.009], { tilt: Math.PI / 2, sides: 36 });
  // Glass has light on it.
  for (const [x, long] of [[-0.02, 0.05], [-0.002, 0.03]] as const) mask.chip([0.008, long, 0.002], WHITE, [x, 0.078, 0.0115], { lean: -0.7 });
  mask.of("paint").string([[-0.03, 0.124, 0], [-0.012, 0.16, 0], [0, 0.18, 0], [0.012, 0.16, 0], [0.03, 0.124, 0]], 0.003, PAINT.red);
  return thatNods(await mask.glue(), isStill);
};
