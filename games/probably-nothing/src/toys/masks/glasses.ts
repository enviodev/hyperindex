import type * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import { type MakeToy, MASK_EYES } from "../toy-model.ts";
import { MaskBench, NEARLY_BLACK, thatNods, WHITE } from "./mask-bench.ts";

/** One square of theirs. Between the middles of the two eyes there are seven. */
const SQUARE = 0.0106;
const RED = "#f3322c";

/** Sixteen squares wide and six high, exactly as Nouns draws them. They belong to everybody. Half of each glass is black, and one looks through that. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  /** From the column and the row that a piece starts at, counted from the upper left. */
  const piece = (column: number, row: number, wide: number, high: number, deep: number, color: THREE.ColorRepresentation, z = 0.084, round = 0.0032) =>
    mask.cushion(roundedShape(wide * SQUARE, high * SQUARE, SQUARE * 0.5), deep, color, [(column + wide / 2 - 9.5) * SQUARE, MASK_EYES.y - 0.001 + (3 - row - high / 2) * SQUARE, z], { round, curve: 2, steps: 2 });
  for (const from of [3, 10]) {
    piece(from, 0, 6, 1, 0.017, RED);
    piece(from, 5, 6, 1, 0.017, RED);
    for (const side of [from, from + 5]) piece(side, 0, 1, 6, 0.0168, RED);
    piece(from + 0.8, 0.8, 2.25, 4.4, 0.006, WHITE, 0.088, 0.001);
    piece(from + 3, 0.8, 2.2, 4.4, 0.006, NEARLY_BLACK, 0.0881, 0.001);
  }
  piece(8.6, 2, 1.8, 1, 0.0165, RED);
  piece(0, 2, 3.6, 1, 0.0165, RED);
  piece(0, 2, 1, 3, 0.0163, RED);
  return thatNods(await mask.glue(), isStill);
};
