import type { MakeToy } from "../toy-model.ts";
import { TOAD_NUMBER_2 } from "./bead-pictures.ts";
import { ironed } from "./beads.ts";
import { MaskBench, NEARLY_BLACK, thatNods, WHITE } from "./mask-bench.ts";

/** Beads again, and only the toad: wide and flat, with its belly on the ground. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  ironed(mask, { rows: TOAD_NUMBER_2, colors: { k: NEARLY_BLACK, s: "#f98f30", m: "#f8e08a", e: "#43c58c", w: WHITE, d: "#c7a559", o: "#cc8e45", t: "#1f4547" }, bead: 0.0076, at: [0, 0.002, 0.092], depth: 0.012, tilt: -0.17 });
  return thatNods(await mask.glue(), isStill);
};
