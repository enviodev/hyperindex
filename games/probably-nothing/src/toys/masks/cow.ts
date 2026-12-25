import * as THREE from "three";
import { tapered } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, NEARLY_BLACK, thatNods } from "./mask-bench.ts";

/** Cream in the warm light of a lamp. */
const HIDE = new THREE.Color(1.12, 1.16, 1.35);
const DOTS = "#2a2022";
/** Straight on top, and narrow below. */
const head = (): THREE.Shape => new THREE.Shape().moveTo(-0.056, 0.142).lineTo(0.056, 0.142).quadraticCurveTo(0.064, 0.142, 0.062, 0.132).lineTo(0.044, 0.018).quadraticCurveTo(0.041, 0.002, 0.026, 0.002).lineTo(-0.026, 0.002).quadraticCurveTo(-0.041, 0.002, -0.044, 0.018).lineTo(-0.062, 0.132).quadraticCurveTo(-0.064, 0.142, -0.056, 0.142);
/** Cream on a dark disc, with two dots to look through and two for a nose. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  mask.drum(0.094, 0.094, 0.01, NEARLY_BLACK, [0, 0.0942, 0.066], { tilt: Math.PI / 2, sides: 40 });
  mask.of("felt").cushion(head(), 0.034, HIDE, [0, 0, 0.072], { round: 0.013, curve: 7 });
  for (const side of [-1, 1]) {
    mask.add(tapered([[side * 0.036, 0.132, 0.088], [side * 0.066, 0.146, 0.088], [side * 0.084, 0.168, 0.088], [side * 0.082, 0.19, 0.088]], 0.0135, 0.0025, { along: 10, sides: 10 }), HIDE, [0, 0, 0]);
    mask.ball([0.027, 0.0125, 0.008], HIDE, [side * 0.0725, 0.113, 0.086], { lean: side * -0.35, around: 16 });
  }
  mask.of("paint");
  for (const side of [-1, 1]) mask.ball([0.0118, 0.0128, 0.004], DOTS, [side * 0.026, 0.096, 0.1055], { around: 20 }).ball([0.005, 0.0062, 0.003], DOTS, [side * 0.0145, 0.036, 0.1055], { around: 14 });
  return thatNods(await mask.glue(), isStill);
};
