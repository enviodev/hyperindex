import * as THREE from "three";
import { plain } from "../../world/workshop.ts";
import { MASK_EYES, type MakeToy } from "../toy-model.ts";
import { INK, MaskBench } from "./mask-bench.ts";

const BAG = "#cf9d62";
/** A paper bag with two holes that sit a bit crooked. It looks friendly all the same. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench).of("card");
  // Square, but somebody has had their head in it: it bulges in the middle and goes in at the top.
  const bag = new THREE.BoxGeometry(0.17, 0.17, 0.15, 6, 7, 5).toNonIndexed();
  const at = bag.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const up = y / 0.085;
    const out = 1 + 0.09 * Math.cos(up * 1.4) - 0.1 * Math.max(0, up) ** 3;
    const round = 1 - 0.13 * (Math.abs(x) / 0.085) ** 2 * (Math.abs(z) / 0.075) ** 2;
    at.setXYZ(i, x * out * round, y + (up > 0.9 ? 0.006 * Math.sin(x * 60) : 0), z * out * round);
  }
  bag.computeVertexNormals();
  mask.add(plain(bag), BAG, [0, 0.086, 0]);
  // Folded over at the top, and at the bottom.
  mask.slab([0.166, 0.028, 0.03], "#dcae72", [0, 0.172, 0], { lean: 0.03 }, 0.009).slab([0.178, 0.018, 0.158], "#dcae72", [0, 0.0095, 0], {}, 0.008);
  mask.of("paint");
  for (const [x, up, size] of [[-1, -0.003, 0.0185], [1, 0.005, 0.0165]] as const) {
    const [ex, ey] = [(x * MASK_EYES.apart) / 2, MASK_EYES.y + 0.012 + up];
    mask.ball([size, size * 1.12, 0.004], INK, [ex, ey, 0.082], { around: 13 }).ring(size * 1.02, 0.0022, "#a4713c", [ex, ey, 0.0825], { sides: 12 });
    mask.ball([size * 0.3, size * 0.3, 0.002], "#fff", [ex - size * 0.3, ey + size * 0.42, 0.0855], { around: 7 });
  }
  // A crease that happens to look pleased.
  mask.ring(0.024, 0.0016, "#a4713c", [0.003, 0.05, 0.0835], { from: 0.6, part: 0.3, sides: 9 });
  mask.rosy(0.081, { apart: 0.118, y: 0.052, size: 0.011 });
  return { group: await mask.glue() };
};
