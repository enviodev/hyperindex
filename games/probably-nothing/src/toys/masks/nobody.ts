import * as THREE from "three";
import { plain } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatNods, WHITE } from "./mask-bench.ts";

const [HOOD, SEAM] = ["#56699a", "#465786"];
const FACE = { y: 0.092, z: 0.076, wide: 0.047, high: 0.055 };

/** A hood with a mirror where the face should be. Nobody knows it, so whoever looks in sees their own. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench).of("felt");
  // Up to a soft point a little behind the middle, and out again over the shoulders.
  const outline = [[0.098, 0], [0.099, 0.012], [0.09, 0.026], [0.081, 0.04], [0.082, 0.064], [0.083, 0.092], [0.078, 0.122], [0.064, 0.15], [0.044, 0.171], [0.022, 0.186], [0.006, 0.193], [0.0001, 0.194]] as const;
  const hood = new THREE.LatheGeometry(new THREE.SplineCurve(outline.map(([x, y]) => new THREE.Vector2(x, y))).getPoints(18), 30).scale(1, 1, 0.86);
  const at = hood.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setZ(i, at.getZ(i) - Math.max(0, at.getY(i) - 0.13) * 0.35);
  hood.computeVertexNormals();
  mask.add(plain(hood), HOOD, [0, 0, 0]);
  // The edge of the hood, rolled over.
  mask.add(plain(new THREE.TorusGeometry(1, 0.11, 7, 36).scale(FACE.wide + 0.006, FACE.high + 0.006, 0.09)), SEAM, [0, FACE.y, FACE.z]);
  for (const side of [-1, 1]) mask.string([[side * 0.02, 0.034, 0.076], [side * 0.0225, 0.029, 0.086], [side * 0.0225, 0.019, 0.089]], 0.0032, WHITE, 6).ball([0.0048, 0.0062, 0.0048], WHITE, [side * 0.0225, 0.0175, 0.089], { around: 10 });
  mask.of("gloss").ball([FACE.wide, FACE.high, 0.011], "#dcebf5", [0, FACE.y, FACE.z - 0.001], { around: 32 });
  // Glass has light on it.
  for (const [x, long, wide] of [[-0.02, 0.052, 0.0085], [-0.002, 0.034, 0.005]] as const) mask.slab([wide, long, 0.002], WHITE, [x, FACE.y + 0.013, FACE.z + 0.0095], { lean: -0.6, tilt: -0.06 }, 0.0009);
  // The one thing that everybody knows of him.
  const [x, y, z] = [0.047, 0.044, 0.094];
  mask.of("paint").drum(0.0205, 0.0205, 0.007, "#f7931a", [x, y, z], { tilt: Math.PI / 2, sides: 32 });
  mask.chip([0.0034, 0.0205, 0.002], WHITE, [x - 0.0045, y, z + 0.004]);
  for (const side of [-1, 1]) mask.ring(0.0048, 0.0016, WHITE, [x + 0.0005, y + side * 0.0048, z + 0.004], { from: 0.75, part: 0.5, sides: 10 });
  for (const dx of [-0.0025, 0.0025]) for (const dy of [-0.0125, 0.0125]) mask.chip([0.0022, 0.005, 0.002], WHITE, [x + dx, y + dy, z + 0.004]);
  return thatNods(await mask.glue(), isStill);
};
