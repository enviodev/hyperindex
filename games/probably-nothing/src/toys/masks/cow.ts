import * as THREE from "three";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatNods } from "./mask-bench.ts";

/** Cream in the warm light of a lamp. */
const HIDE = new THREE.Color(1.12, 1.16, 1.35);
const DOTS = "#2a2022";
/** Horns and ears in one piece with the head, and narrow below. */
function head(): THREE.Shape {
  const right: readonly (readonly [number, number, number, number, number, number])[] = [
    [0.014, 0.146, 0.034, 0.143, 0.045, 0.156], [0.058, 0.178, 0.095, 0.182, 0.094, 0.167], [0.092, 0.148, 0.072, 0.149, 0.07, 0.135],
    [0.074, 0.137, 0.099, 0.142, 0.098, 0.124], [0.096, 0.098, 0.076, 0.09, 0.0605, 0.094], [0.056, 0.07, 0.052, 0.052, 0.049, 0.036], [0.044, -0.006, 0.02, 0.001, 0, 0.001],
  ];
  const shape = new THREE.Shape().moveTo(0, 0.146);
  for (const [a, b, c, d, x, y] of right) shape.bezierCurveTo(a, b, c, d, x, y);
  for (const [i, [a, b, c, d]] of [...right.entries()].reverse()) {
    const [x, y] = i > 0 ? right[i - 1]!.slice(4) : [0, 0.146];
    shape.bezierCurveTo(-c, d, -a, b, -x!, y!);
  }
  return shape;
}
/** Cream, thick and soft, with two dots to look through and two for a nose. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench).of("felt");
  mask.cushion(head(), 0.036, HIDE, [0, 0, 0.068], { round: 0.0155, curve: 7 });
  mask.of("paint");
  for (const side of [-1, 1]) mask.ball([0.0118, 0.0128, 0.004], DOTS, [side * 0.024, 0.098, 0.1035], { around: 20 }).ball([0.005, 0.0062, 0.003], DOTS, [side * 0.0145, 0.036, 0.1035], { around: 14 });
  return thatNods(await mask.glue(), isStill);
};
