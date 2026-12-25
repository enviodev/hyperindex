import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { hold, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [WHITE, TEAL, SOLE, BOX, INSIDE] = [SUNLIT.white, "#2f9c95", "#ffe2ac", "#ee8a34", "#c9671f"];
/** A sole from below, the toe at +x. The inner side of it is straighter. */
const sole = (inner: number) => new THREE.Shape().moveTo(-0.052, 0).bezierCurveTo(-0.054, 0.027, -0.026, 0.026, 0, 0.021 * (inner < 0 ? 1.12 : 0.9)).bezierCurveTo(0.03, 0.03, 0.066, 0.031, 0.067, inner * 0.004).bezierCurveTo(0.066, -0.031, 0.03, -0.03, 0, -0.021 * (inner > 0 ? 1.12 : 0.9)).bezierCurveTo(-0.026, -0.026, -0.054, -0.027, -0.052, 0);

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  const [wide, high, deep, thick] = [0.19, 0.042, 0.125, 0.006];
  toy.on("box", [0, 0, 0]).box([wide, thick, deep], 0.002, INSIDE, [0, thick / 2, 0]);
  for (const side of [-1, 1]) toy.box([wide, high, thick], 0.0025, BOX, [0, high / 2, side * (deep - thick) / 2]).box([thick, high, deep], 0.0025, BOX, [side * (wide - thick) / 2, high / 2, 0]);
  toy.box([wide - 0.014, 0.012, deep - 0.014], 0.004, SUNLIT.white, [0, 0.03, 0]);
  toy.print([0.12, 0.03], [240, 68], writing(["do not wear"], "#5a2410"), [0, 0.021, deep / 2 + 0.0005]);
  toy.print([0.13, 0.038], [240, 82], writing(["size: only for", "looking at"], "#5a2410"), [0, 0.021, -deep / 2 - 0.0005], { turn: Math.PI });

  const sneaker = (name: string, [x, y, z]: Where, side: number) => {
    toy.on(name, [x, y, z]);
    const put = ([dx, dy, dz]: Where): Where => [x + dx, y + dy, z + dz];
    toy.slab(sole(side), 0.019, SOLE, put([0, 0.0095, 0]), { tilt: -Math.PI / 2, round: 0.0034, curves: 6 }).slab(sole(side), 0.004, TEAL, put([0, 0.02, 0]), { tilt: -Math.PI / 2, round: 0.001, curves: 6 });
    toy.body(new SoftBody([
      { from: put([-0.026, 0.034, 0]), to: put([0.036, 0.029, 0]), fat: [0.0225, 0.0215] },
      { at: put([-0.026, 0.062, 0]), size: [0.0235, 0.034, 0.0205], boxy: 0.25, melt: 0.02 },
      { at: put([-0.026, 0.1, 0]), size: [0.0165, 0.02, 0.0145], melt: 0.004, isHole: true },
    ], 0.0118, WHITE));
    toy.lathe([[0.0215, 0], [0.0245, 0.002], [0.0245, 0.0085], [0.0215, 0.011], [0.017, 0.009], [0.0165, 0]], TEAL, put([-0.026, 0.08, 0]), { around: 14 });
    toy.ball([0.0215, 0.0175, 0.0245], TEAL, put([0.0405, 0.026, 0]), { around: 12 }).ball([0.012, 0.024, 0.0175], TEAL, put([-0.0415, 0.042, 0]), { around: 10 });
    // The tongue, and laces across it that are tied.
    toy.ball([0.0055, 0.018, 0.013], TEAL, put([-0.002, 0.079, 0]), { lean: -0.35, around: 9 });
    for (const [dx, dy, wideness] of [[0.021, 0.051, 0.0155], [0.011, 0.059, 0.0165], [0.0025, 0.07, 0.017]] as const) toy.strand([put([dx - 0.007, dy - 0.006, wideness]), put([dx, dy + 0.001, wideness * 0.55]), put([dx, dy + 0.001, -wideness * 0.55]), put([dx - 0.007, dy - 0.006, -wideness])], 0.0026, TEAL, { segments: 5, sides: 4 });
    for (const turn of [0.65, -0.5]) toy.add(new THREE.TorusGeometry(0.0072, 0.0019, 4, 10).scale(1.25, 0.8, 1), TEAL, put([0.012 + turn * 0.003, 0.073, 0.0075 * Math.sign(turn)]), { turn: -Math.PI / 2 + turn, lean: 0 });
  };
  sneaker("left", [-0.038, 0.034, -0.03], -1);
  sneaker("right", [0.026, 0.034, 0.026], 1);
  // On a string from the front one.
  toy.on("right").strand([[0, 0.122, 0.05], [-0.024, 0.108, 0.054], [-0.04, 0.094, 0.058]], 0.0013, "#8a5a3c", { segments: 5, sides: 4 });
  toy.print([0.045, 0.028], [120, 74], writing(["1 of 1"], "#33271d", "#fff3dc"), [-0.058, 0.08, 0.061], { lean: 0.16 });

  return toy.finish((joint, { trick }) => {
    const shoe = joint("right");
    // Out of the box, one step, and in again.
    const out = hold(trick, 0.05, 2.6, 0.55);
    const steps = hold(trick, 0.75, 1.9, 0.3);
    shoe.position.add(new THREE.Vector3(0.012 * out, -0.012 * out + Math.sin(out * Math.PI) * 0.06, 0.09 * out));
    shoe.rotation.z = 0.35 * Math.sin(trick * Math.PI * 3.2) * steps;
    joint("left").rotation.z = 0.06 * Math.sin(trick * 9) * steps;
  }, { seconds: 2.7, still: 1.12, isStill });
};
