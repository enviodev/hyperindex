import * as THREE from "three";
import { SoftBody } from "../soft-body.ts";
import { blink, breathe, hold, INK, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [FUR, FACE, WHITE, BLACK, GOLD] = ["#553a34", "#ffb596", SUNLIT.white, SUNLIT.black, "#eaa614"] as const;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const face = new SoftBody([
    { at: [-0.021, 0.078, 0.03], size: [0.0255, 0.0245, 0.0285], melt: 0.005 },
    { at: [0.021, 0.078, 0.03], size: [0.0255, 0.0245, 0.0285], melt: 0.005 },
    { at: [0, 0.044, 0.034], size: [0.043, 0.03, 0.034], melt: 0.008 },
  ], 0.0119, FACE);
  toy.on("monkey", [0, 0, 0]).body(face).ball([0.066, 0.06, 0.056], FUR, [0, 0.068, 0], { around: 28 });
  for (const side of [-1, 1]) toy.ball([0.0265, 0.0275, 0.012], FUR, [side * 0.076, 0.077, -0.004], { around: 14, turn: side * 0.15 }).ball([0.0175, 0.0185, 0.007], FACE, [side * 0.0775, 0.076, 0.0055], { around: 14, turn: side * 0.15 });
  toy.on("eyes", [0, 0.079, 0.056], "monkey");
  for (const side of [-1, 1]) toy.eye(face.touch([side * 0.019, 0.079, 0]), 0.0088);
  toy.on("monkey");
  for (const side of [-1, 1]) toy.stick(new THREE.SphereGeometry(0.0026, 7, 5).scale(1, 0.8, 0.5), "#8a4a35", face.touch([side * 0.0058, 0.0575, 0]));
  toy.smile(face.touch([0, 0.054, 0]), 0.0215, INK, { bend: 0.62, thick: 0.075 });

  // It was made for a smaller head.
  toy.on("cap", [0, 0.12, 0], "monkey");
  const at = [0, 0.117, -0.002] as const;
  toy.lathe([[0, 0], [0.0385, 0], [0.0395, 0.002], [0.0395, 0.0155], [0.0385, 0.0165]], BLACK, at, { around: 28 });
  toy.lathe([[0.0385, 0.0155], [0.046, 0.022], [0.0555, 0.0335], [0.056, 0.0375], [0.052, 0.0415], [0.03, 0.0465], [0, 0.048]], WHITE, at, { around: 28 });
  toy.ball([0.0385, 0.0042, 0.027], BLACK, [0, 0.1165, 0.0355], { tilt: 0.34, around: 16, stuff: "gloss" });
  toy.print([0.036, 0.036], [128, 128], anchor, [0, 0.1385, 0.0475], { tilt: 0.42 });
  toy.print([0.05, 0.0135], [200, 54], writing(["MORGAN"], INK, "#fff3dc"), [0, 0.1255, -0.0424], { turn: Math.PI });

  // A paper boat, as one folds them.
  const boat = new THREE.Shape([[-0.026, 0.012], [-0.0165, 0], [0.0165, 0], [0.026, 0.012]].map(([x, y]) => new THREE.Vector2(x, y)));
  const sail = new THREE.Shape([[-0.0145, 0.009], [0.0145, 0.009], [0, 0.031]].map(([x, y]) => new THREE.Vector2(x, y)));
  toy.on("boat", [0, 0.124, 0], "monkey").slab(sail, 0.004, SUNLIT.white, [0, 0.124, 0]).slab(boat, 0.014, "#ffffff", [0, 0.124, 0], { round: 0.0015 });

  return toy.finish((joint, { life, trick }) => {
    const lifts = hold(trick, 0.05, 2.6, 0.45);
    joint("cap").position.add(new THREE.Vector3(0.036 * lifts, 0.052 * lifts, 0));
    joint("cap").rotation.z = -0.07 - 0.42 * lifts;
    joint("boat").scale.setScalar(Math.max(0.001, hold(trick, 0.2, 2.5, 0.2)));
    joint("boat").rotation.z = 0.12 * Math.sin((trick - 0.6) * 6) * lifts;
    joint("monkey").rotation.x = 0.1 * lifts;
    joint("monkey").scale.y = 1 + breathe(life, 0.006);
    joint("eyes").scale.y = blink(life, 4.4);
  }, { seconds: 2.7, still: 1.3, isStill });
};

function anchor(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.strokeStyle = GOLD;
  context.lineWidth = 13;
  const [x, y] = [width / 2, height / 2];
  context.beginPath();
  context.arc(x, y - 40, 11, 0, Math.PI * 2);
  context.moveTo(x, y - 28);
  context.lineTo(x, y + 48);
  context.moveTo(x - 24, y - 14);
  context.lineTo(x + 24, y - 14);
  context.moveTo(x - 44, y + 10);
  context.quadraticCurveTo(x - 40, y + 47, x, y + 48);
  context.quadraticCurveTo(x + 40, y + 47, x + 44, y + 10);
  context.stroke();
}
