import * as THREE from "three";
import { cutOut, PAINT, roundedShape } from "../../world/workshop.ts";
import { type MakeToy, MASK_EYES } from "../toy-model.ts";
import { INK, MaskBench, WHITE } from "./mask-bench.ts";

/** Big, square, red, and made of cardboard. They belong to everybody. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench);
  const [side, y] = [0.082, MASK_EYES.y - 0.024];
  for (const x of [-0.046, 0.046]) {
    const rim = roundedShape(side, side, 0.014);
    rim.holes.push(roundedShape(side - 0.03, side - 0.03, 0.006) as THREE.Path);
    mask.add(cutOut(rim, 0.02, 0.004), PAINT.red, [x, y, 0.078]);
    // White, and then black on the side everybody looks to.
    mask.slab([side - 0.026, side - 0.026, 0.006], WHITE, [x, y, 0.084], {}, 0.002).slab([(side - 0.026) / 2, side - 0.026, 0.006], INK, [x + (side - 0.026) / 4, y, 0.0855], {}, 0.002);
    mask.chip([0.01, 0.01, 0.003], WHITE, [x + 0.008, y + 0.013, 0.0885]);
  }
  mask.slab([0.026, 0.02, 0.018], PAINT.red, [0, y + 0.006, 0.086], {}, 0.005);
  // Arms, with a corner in each, as wide as a head.
  for (const x of [-1, 1]) mask.slab([0.012, 0.02, 0.09], PAINT.red, [x * 0.086, y + 0.008, 0.036], {}, 0.004).slab([0.012, 0.034, 0.018], PAINT.red, [x * 0.086, y - 0.004, -0.008], {}, 0.004);
  return { group: await mask.glue() };
};
