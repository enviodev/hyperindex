import * as THREE from "three";
import { type Lock, Mane } from "../mane.ts";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const OATMEAL = "#f0d3a2";
const HOOF = "#b9764a";
const CARD = "#d8a25c";
const [RUST, MUSTARD, SEA] = ["#d4572b", "#f3b52f", "#3fae95"];
/** She stands sideways and looks round at whoever has the comb. */
const LOOKS = 0.42;
/** What the comb brings out, one with each stroke. */
const LOST_THINGS = ["carrot", "ticket", "duck"] as const;
const HEAD: Where = [0.036, 0.122, 0.022];
/** Somewhere on her head: how far to her left, up, and to the front. */
const onHead = (left: number, up: number, front: number): Where => [HEAD[0] + Math.cos(LOOKS) * left + Math.sin(LOOKS) * front, HEAD[1] + up, HEAD[2] - Math.sin(LOOKS) * left + Math.cos(LOOKS) * front];
const FRONT: Where = [Math.sin(LOOKS), 0, Math.cos(LOOKS)];
/** All of it grows from the top of her head and down her neck, and three locks from behind. */
const HAIR: readonly Lock[] = ([
  // Over one of her eyes, and beside the other.
  [SEA, [0.02, 0.046, 0.012], [0.9, 0.7, 1.1], 0.076, 0.0135],
  [RUST, [0.012, 0.049, 0.008], [0.5, 1, 1.2], 0.076, 0.0125],
  [MUSTARD, [-0.014, 0.048, 0.012], [-1, 0.8, 0.8], 0.062, 0.013],
  // Down the side where the comb goes.
  [RUST, [-0.022, 0.044, -0.002], [-1.2, 0.8, 0.5], 0.098, 0.0175],
  [SEA, [-0.02, 0.044, -0.016], [-1.2, 0.9, 0.1], 0.118, 0.019],
  [MUSTARD, [-0.026, 0.026, -0.03], [-1.2, 0.5, 0.2], 0.1, 0.019],
  [RUST, [-0.024, 0.01, -0.042], [-1.1, 0.3, 0], 0.085, 0.017],
  // Over the top and down behind.
  [MUSTARD, [0, 0.05, -0.006], [-0.5, 1, -0.7], 0.1, 0.0195],
  [RUST, [0.006, 0.046, -0.022], [0.1, 0.9, -1], 0.092, 0.019],
  [SEA, [0.002, 0.026, -0.042], [-0.2, 0.6, -1], 0.07, 0.0175],
  [MUSTARD, [0.022, 0.044, -0.014], [1, 0.8, -0.5], 0.108, 0.0175],
  [SEA, [0.028, 0.03, -0.03], [0.8, 0.6, -0.8], 0.1, 0.0175],
] as const).map(([color, root, [left, up, front], long, thick]) => ({ color, root: onHead(root[0], root[1], root[2]), out: [Math.cos(LOOKS) * left + Math.sin(LOOKS) * front, up, Math.cos(LOOKS) * front - Math.sin(LOOKS) * left], long, thick }));
const TAIL: readonly Lock[] = [
  { color: MUSTARD, root: [-0.07, 0.082, 0], out: [-1, 1.1, 0.1], long: 0.1, thick: 0.018 },
  { color: RUST, root: [-0.07, 0.076, 0.006], out: [-1, 0.6, 0.6], long: 0.082, thick: 0.016 },
  { color: SEA, root: [-0.07, 0.076, -0.007], out: [-1, 0.6, -0.6], long: 0.084, thick: 0.016 },
];

export const make: MakeToy = async (_, isStill) => {
  const toy = new SoftToy("felt");
  const body = new SoftBody([
    { at: [-0.022, 0.064, 0], size: [0.054, 0.042, 0.042] },
    { from: [0.003, 0.08, 0.004], to: [0.028, 0.106, 0.014], fat: [0.034, 0.03], melt: 0.03 },
    ...([[-0.052, 0.023, 0], [-0.05, -0.023, 0.005], [0.01, 0.026, 0.007], [0.012, -0.022, 0]] as const).flatMap(([x, z, up]) => [
      { from: [x, 0.044, z] as const, to: [x * 1.06, 0.021 + up, z * 1.08] as const, fat: [0.0195, 0.02] as const, melt: 0.016 },
      { at: [x * 1.06, 0.011 + up, z * 1.08] as const, size: [0.0215, 0.012, 0.0215] as const, melt: 0.006, color: HOOF },
    ]),
  ], 0.016, OATMEAL);
  toy.on("pony", [-0.02, 0, 0]).body(body);
  toy.print([0.084, 0.054], [190, 122], dottedWing, [-0.033, 0.064, -0.0462], { turn: Math.PI, round: 0.072, isBall: true });
  toy.on("wing", [-0.012, 0.086, 0.038], "pony");
  const wing = new THREE.Shape().moveTo(0.004, 0).bezierCurveTo(-0.004, 0.028, -0.03, 0.045, -0.062, 0.043).bezierCurveTo(-0.071, 0.035, -0.062, 0.026, -0.053, 0.025).bezierCurveTo(-0.061, 0.016, -0.052, 0.008, -0.043, 0.009).bezierCurveTo(-0.049, -0.001, -0.036, -0.008, -0.028, -0.004).bezierCurveTo(-0.016, -0.013, 0, -0.011, 0.004, 0);
  toy.slab(wing, 0.008, CARD, [-0.014, 0.077, 0.047], { tilt: -0.3, curves: 5 });
  for (const [x, y] of [[-0.028, 0.0205], [-0.024, 0.008], [-0.017, -0.001]] as const) toy.strand([[-0.016 + x * 0.25, 0.081 + y * 0.6, 0.0515], [-0.014 + x * 1.2, 0.078 + y * 0.95, 0.052]], 0.0014, "#9a6632", { segments: 1, sides: 4 });

  toy.on("head", [0.03, 0.105, 0.012], "pony");
  const head = new SoftBody([
    { at: HEAD, size: [0.055, 0.048, 0.049], turn: LOOKS },
    { at: onHead(0, -0.02, 0.034), size: [0.0335, 0.0245, 0.028], turn: LOOKS, melt: 0.016, color: "#fde9c6" },
    { from: onHead(-0.035, 0.029, -0.004), to: onHead(-0.053, 0.056, -0.002), fat: [0.0135, 0.007], melt: 0.008 },
    { from: onHead(0.035, 0.029, -0.004), to: onHead(0.056, 0.051, -0.002), fat: [0.0135, 0.007], melt: 0.008 },
  ], 0.0148, OATMEAL, [{ at: onHead(-0.039, -0.019, 0.032), radius: 0.022, color: "#f58f86" }, { at: onHead(0.039, -0.019, 0.032), radius: 0.022, color: "#f58f86" }]);
  toy.body(head);
  const face = (left: number, up: number) => head.touch(onHead(left, up, 0), FRONT);
  for (const left of [-0.009, 0.009]) toy.stick(new THREE.SphereGeometry(0.0028, 6, 4).scale(1, 1.3, 0.5), "#a5663e", face(left, -0.013));
  toy.smile(face(0, -0.0265), 0.0078, "#7a3f28");
  for (const [left, up] of [[-0.018, -0.011], [-0.022, -0.015], [0.02, -0.012]] as const) toy.stick(new THREE.SphereGeometry(0.0017, 5, 3).scale(1, 1, 0.4), "#c47f4a", face(left, up - 0.004));
  toy.on("eyes", onHead(0, 0.003, 0.04), "head").eye(face(-0.0275, 0.003), 0.0148, { color: "#3a2116", how: { stuff: "felt" } }).eye(face(0.0275, 0.003), 0.0134, { color: "#3a2116", how: { stuff: "felt" } });

  // The horn is a rolled-up card, with tape round its foot.
  toy.lathe([[0.0145, 0], [0.0105, 0.022], [0.006, 0.043], [0.0005, 0.062]], CARD, onHead(0.002, 0.038, 0.026), { tilt: 0.42, lean: -0.24, around: 9 });
  toy.strand([onHead(-0.011, 0.055, 0.038), onHead(0.004, 0.052, 0.046), onHead(0.016, 0.06, 0.032)], 0.0016, "#a8712f", { segments: 5, sides: 4 });
  toy.ball([0.027, 0.0055, 0.0115], "#c08845", onHead(0, 0.041, 0.034), { tilt: 0.9, turn: LOOKS, lean: 0.1, around: 8 });

  // What was in the mane. It is very small until it falls out.
  const LOST: Where = [-0.028, 0.12, 0.05];
  toy.on("carrot", LOST).lathe([[0.0005, -0.022], [0.007, 0], [0.0085, 0.008], [0, 0.012]], "#f2802e", LOST, { around: 7 }).strand([[LOST[0], LOST[1] + 0.01, LOST[2]], [LOST[0] + 0.003, LOST[1] + 0.026, LOST[2]]], 0.0035, "#58ab4f", { segments: 1, sides: 4 });
  toy.on("ticket", LOST).print([0.034, 0.02], [60, 36], writing(["TRAIN"], "#b8372c", "#ffe7a6"), LOST);
  toy.on("duck", LOST).ball([0.0145, 0.012, 0.017], "#f8c630", LOST, { around: 8 }).ball(0.0112, "#f8c630", [LOST[0], LOST[1] + 0.0165, LOST[2] + 0.005], { around: 8 }).ball([0.0055, 0.0025, 0.006], "#f0802a", [LOST[0], LOST[1] + 0.0145, LOST[2] + 0.017], { around: 6 });
  for (const side of [-1, 1]) toy.ball(0.0019, INK, [LOST[0] + side * 0.0055, LOST[1] + 0.0185, LOST[2] + 0.0145], { around: 5 });

  const mane = new Mane([...HAIR, ...TAIL], [{ at: HEAD, radius: 0.047 }, { at: [-0.032, 0.062, 0], radius: 0.039 }, { at: [0, 0.07, 0], radius: 0.041 }], "pony");
  // As it hangs, and not as it was thought of.
  for (let i = 0; i < 40; i++) mane.update(1 / 30);

  let combed = -1;
  let [blown, since] = [0, 0];
  const toGroup = new THREE.Matrix4();
  const [eyes, up] = [new THREE.Vector3(...onHead(0.026, 0.01, 0.056)), new THREE.Vector3(0.0006, 0.0052, 0.0012)];
  const model = await toy.finish((joint, { life, trick }) => {
    since = trick;
    const isLast = combed % LOST_THINGS.length === LOST_THINGS.length - 1;
    const pulled = hold(trick, 0.05, 0.7, 0.25);
    for (const [i, name] of LOST_THINGS.entries()) {
      const fallen = i === combed % LOST_THINGS.length ? trick - 0.4 : 0;
      const node = joint(name);
      const fall = Math.min(1, Math.max(0, fallen) / 0.42);
      node.scale.setScalar(Math.max(0.001, rise(fallen, 0, 0.12) * (1 - rise(trick, 2.8, 3.2))));
      node.position.add(new THREE.Vector3((i - 1) * 0.045 * fall, (i === 2 ? -0.108 : -0.111) * fall * fall + Math.abs(wobble(fallen, 0.42, 1)) * 0.016, 0.028 * fall));
      node.rotation.z = i === 0 ? fall * 1.45 : i === 1 ? wobble(fallen, 0.1, 1) * 0.5 : 0;
    }
    // After the last of it a long breath out, and there you are.
    blown = isLast ? hold(trick, 1.2, 2.9, 0.3) : 0;
    joint("pony").rotation.z = pulled * 0.06 - blown * 0.05;
    joint("pony").scale.y = 1 + breathe(life, 0.009) - blown * 0.03;
    joint("eyes").scale.setScalar(1 + 0.2 * blown).setY((1 + 0.22 * blown) * Math.min(blink(life, 5.3), 1 - 0.85 * pulled));
    joint("wing").rotation.set(-0.35 * hold(trick, 0.9, 2.6, 0.4) * Math.abs(Math.sin((trick - 0.9) * Math.PI * 0.95)), 0, breathe(life, 0.03));
  }, { seconds: 3.3, still: 1.9, isStill, wears: mane.mesh });
  const stroke = (at: THREE.Vector3, by: THREE.Vector3) => {
    toGroup.copy(mane.mesh.matrix).invert();
    mane.stroke(at.clone().applyMatrix4(toGroup), by);
  };
  return {
    ...model,
    stroke,
    trick: () => {
      if (since === 0) combed++;
      model.trick!();
    },
    update: (dt) => {
      model.update!(dt);
      if (blown > 0) mane.stroke(eyes, up.clone().multiplyScalar(blown * dt * 60));
      mane.update(dt);
    },
  };
};

function dottedWing(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.strokeStyle = "#8a4f2a";
  context.lineWidth = 4.5;
  context.setLineDash([9, 9]);
  context.beginPath();
  context.moveTo(width * 0.08, height * 0.62);
  context.bezierCurveTo(width * 0.12, height * 0.2, width * 0.5, height * 0.02, width * 0.93, height * 0.1);
  context.bezierCurveTo(width * 0.98, height * 0.34, width * 0.86, height * 0.4, width * 0.8, height * 0.42);
  context.bezierCurveTo(width * 0.88, height * 0.66, width * 0.7, height * 0.72, width * 0.64, height * 0.72);
  context.bezierCurveTo(width * 0.6, height * 0.98, width * 0.16, height * 1.02, width * 0.08, height * 0.62);
  context.stroke();
  context.setLineDash([]);
  context.translate(width * 0.27, height * 0.16);
  writing(["wing", "goes", "here"], "#8a4f2a")(context, width * 0.54, height * 0.66);
}
