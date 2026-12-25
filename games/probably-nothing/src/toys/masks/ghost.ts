import * as THREE from "three";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatNods, WHITE } from "./mask-bench.ts";

/** A smooth drop, wider below, with three round waves for feet. */
function drop(): THREE.Shape {
  return new THREE.Shape().moveTo(-0.08, 0.03).bezierCurveTo(-0.074, 0.075, -0.071, 0.187, 0, 0.187).bezierCurveTo(0.071, 0.187, 0.074, 0.075, 0.08, 0.03)
    .bezierCurveTo(0.085, 0.002, 0.036, 0.002, 0.0275, 0.024).bezierCurveTo(0.022, -0.004, -0.022, -0.004, -0.0275, 0.024).bezierCurveTo(-0.036, 0.002, -0.085, 0.002, -0.08, 0.03);
}
/** White on purple. It has two eyes to look through, and no mouth. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  mask.drum(0.094, 0.094, 0.01, "#a294f0", [0, 0.0942, 0.066], { tilt: Math.PI / 2, sides: 40 });
  mask.of("felt").cushion(drop(), 0.034, WHITE, [0, 0.004, 0.073], { round: 0.0165, curve: 14 });
  mask.of("gloss");
  for (const side of [-1, 1]) mask.ball([0.0118, 0.0175, 0.004], "#2a2022", [side * 0.024, 0.112, 0.1065], { around: 20 });
  return thatNods(await mask.glue(), isStill);
};
