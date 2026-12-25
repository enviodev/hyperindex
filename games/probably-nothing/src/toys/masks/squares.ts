import type { MakeToy } from "../toy-model.ts";
import { OUR_PUNK } from "./bead-pictures.ts";
import { ironed } from "./beads.ts";
import { MaskBench, NEARLY_BLACK, thatNods, WHITE } from "./mask-bench.ts";

/** Beads on a blue-grey board: a small face turned a little to the right, in a red woolly hat. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  const [bead, tilt] = [0.0078, -0.17];
  mask.slab([0.194, 0.194, 0.012], "#638596", [0, 0.0972, 0.082], { tilt }, 0.0055);
  ironed(mask, { rows: OUR_PUNK, colors: { k: NEARLY_BLACK, w: WHITE, r: "#d9402f", d: "#a92c22", s: "#ae8b61", o: "#86663f" }, bead, at: [0, 0.0045, 0.1045], tilt });
  return thatNods(await mask.glue(), isStill);
};
