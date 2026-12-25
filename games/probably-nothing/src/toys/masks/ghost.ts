import * as THREE from "three";
import { PAINT, plain } from "../../world/workshop.ts";
import { MASK_EYES, type MakeToy } from "../toy-model.ts";
import { INK, MaskBench } from "./mask-bench.ts";

/** Out to the cloth at a height, on a side. Two corners stick up, as on a pillow. */
function cloth(up: number, angle: number): number {
  const over = up > 0.13 ? Math.sqrt(Math.max(0, 1 - ((up - 0.13) / 0.055) ** 2)) : 1;
  const fold = 1 + 0.07 * Math.max(0, 1 - up / 0.1) * Math.cos(angle * 9);
  return (0.084 + 0.012 * Math.max(0, 1 - up / 0.12)) * over * fold;
}
/** A real pillowcase, with flowers along its hem and one smile more than it needs. */
export const make: MakeToy = async (bench) => {
  const mask = new MaskBench(bench).of("cloth");
  const [around, rows] = [36, 14];
  const sheet = new THREE.CylinderGeometry(1, 1, 1, around, rows, true).toNonIndexed();
  const at = sheet.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const up = (at.getY(i) + 0.5) * 0.185;
    const angle = Math.atan2(at.getX(i), at.getZ(i));
    const out = Math.max(0.001, cloth(up, angle));
    const hem = up < 0.001 ? 0.004 * (1 + Math.cos(angle * 9)) : 0;
    at.setXYZ(i, Math.sin(angle) * out, up + hem, Math.cos(angle) * out);
  }
  sheet.computeVertexNormals();
  mask.add(plain(sheet), "#fff6e4", [0, 0, 0]);
  for (const side of [-1, 1]) mask.ball([0.022, 0.012, 0.012], "#fff6e4", [side * 0.058, 0.17, 0], { lean: side * 0.75, around: 9 });
  mask.of("paint");
  const on = (angle: number, up: number, off = 0.001) => {
    const out = cloth(up, angle) + off;
    return { at: [Math.sin(angle) * out, up, Math.cos(angle) * out] as const, turn: angle };
  };
  for (const [side, size, up] of [[-1, 0.0195, 0.004], [1, 0.0165, 0.012]] as const) {
    const { at: hole, turn } = on((side * MASK_EYES.apart) / 2 / 0.084, MASK_EYES.y + 0.02 + up);
    mask.ball([size, size * 1.12, 0.004], INK, hole, { turn, around: 13 }).ball([size * 0.32, size * 0.32, 0.002], "#fff", [hole[0] - size * 0.3, hole[1] + size * 0.42, hole[2] + 0.004], { around: 7 });
  }
  mask.smile([0, 0.083, 0.0895], 0.021, PAINT.red, 0.0038).smile([0.002, 0.066, 0.0935], 0.016, "#8a63b4", 0.0034);
  mask.rosy(0.079, { apart: 0.112, y: 0.074, size: 0.0115 });
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    const { at: [x, y, z], turn } = on(angle, 0.024, 0.0015);
    for (let leaf = 0; leaf < 5; leaf++) {
      const a = (leaf / 5) * Math.PI * 2;
      mask.ball([0.0058, 0.0058, 0.0022], i % 2 ? "#e2574c" : "#8fb7e0", [x + Math.sin(a) * 0.0075 * Math.cos(turn), y + Math.cos(a) * 0.0075, z - Math.sin(a) * 0.0075 * Math.sin(turn)], { turn, around: 5 });
    }
    mask.ball([0.0045, 0.0045, 0.0035], PAINT.yellow, [x, y, z], { turn, around: 5 });
  }
  // Warm wash, forty degrees.
  mask.chip([0.02, 0.026, 0.002], "#cfe6f2", [0.098, 0.012, 0.01], { turn: 1.4, lean: 0.12 }).chip([0.012, 0.003, 0.0026], PAINT.navy, [0.0985, 0.014, 0.01], { turn: 1.4 });
  return { group: await mask.glue() };
};
