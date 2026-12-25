import { smoothstep } from "../../engine/math.ts";
import { PAINT, Workbench } from "../../world/workshop.ts";
import type { MakeToy } from "../toy-model.ts";
import { MaskBench, thatDoes } from "./mask-bench.ts";

const CARD = "#eac07c";
const TIN = "#d7e3e8";
const HANGS = 0.12;
const WOOL = "#8a5a35";
/** A fat cardboard horn on elastic, with wool round the bottom, and a spork tied on. */
export const make: MakeToy = async (bench, isStill) => {
  const mask = new MaskBench(bench);
  // Rolled up a bit loose, so its end is blunt and it leans.
  mask.drum(0.0075, 0.033, 0.094, CARD, [0.006, 0.146, 0.058], { tilt: 0.12, lean: -0.1, sides: 18 }).ball(0.0076, CARD, [0.0105, 0.192, 0.0635], { around: 9 });
  mask.of("paint");
  for (const [y, r, color] of [[0.121, 0.0275, PAINT.red], [0.143, 0.0205, PAINT.yellow], [0.163, 0.0145, PAINT.teal]] as const) mask.ring(r, 0.0036, color, [0.003 + (y - 0.12) * 0.1, y, 0.0555 + (y - 0.12) * 0.12], { tilt: Math.PI / 2 + 0.3, sides: 16 });
  mask.of("plush");
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    mask.ball([0.021, 0.0175, 0.021], i % 3 ? WOOL : "#a06e42", [Math.sin(angle) * 0.036, 0.097 - Math.cos(angle) * 0.006, 0.054 + Math.cos(angle) * 0.026], { around: 9 });
  }
  // A fringe, because she had one.
  for (const [x, lean] of [[-0.034, 0.35], [-0.012, 0.1], [0.012, -0.15], [0.034, -0.4]] as const) mask.ball([0.0115, 0.02, 0.009], WOOL, [x, 0.0845, 0.083], { lean, around: 9 });
  mask.of("paint");
  // Elastic, round the back and under the chin.
  mask.string([[-0.05, 0.097, 0.05], [-0.084, 0.07, 0.01], [-0.066, 0.012, 0.012], [0, 0.0025, 0.03], [0.066, 0.012, 0.012], [0.084, 0.07, 0.01], [0.05, 0.097, 0.05]], 0.0024, PAINT.pink, 26);
  mask.string([[0.046, 0.1, 0.07], [0.062, 0.088, 0.082], [0.066, 0.076, 0.084]], 0.0013, PAINT.red, 6);
  // It turns by itself, round where it is tied.
  const spork = new MaskBench(new Workbench("spork")).slab([0.0075, 0.036, 0.004], TIN, [0, -0.02, 0], {}, 0.002).ball([0.0125, 0.0155, 0.0045], TIN, [0.001, -0.046, 0], { around: 11 });
  for (const x of [-0.0065, 0, 0.0065]) spork.chip([0.0036, 0.0115, 0.0034], TIN, [0.002 + x, -0.0635, 0]);
  const [group, hanging] = await Promise.all([mask.glue(), spork.glue()]);
  hanging.position.set(0.068, 0.076, 0.085);
  hanging.rotation.z = HANGS;
  group.add(hanging);
  return thatDoes(group, isStill, 1.2, (t) => {
    hanging.rotation.z = HANGS + smoothstep(0, 1, t) * Math.PI * 2;
    group.position.y = Math.sin(Math.min(1, t * 3) * Math.PI) * 0.02;
  });
};
