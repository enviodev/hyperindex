import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import { SoftBody, type Where } from "../soft-body.ts";
import { breathe, hold, INK, rise, SoftToy, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const BOX = "#e3ad66";
const DOOR = "#f6cf8d";
const FRONT = 0.049;
const CAT = "#f08a3c";
const KEYHOLES = { red: { at: [-0.0245, 0.079], size: 0.0165, color: "#e2453b" }, yellow: { at: [0.0245, 0.079], size: 0.0165, color: "#ffc62e" }, blue: { at: [0, 0.05], size: 0.0128, color: "#3f8fd0" } } as const;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  toy.on("safe", [0, 0, 0]).body(new SoftBody([{ at: [0, 0.07, 0], size: [0.064, 0.056, 0.047], boxy: 0.62 }], 0.0155, BOX));
  for (const x of [-0.04, 0.04]) for (const z of [-0.026, 0.026]) toy.ball([0.0175, 0.0145, 0.0165], "#b9743c", [x, 0.0145, z], { around: 8 });
  toy.slab(roundedShape(0.1, 0.084, 0.022), 0.01, DOOR, [0, 0.0695, 0.044], { round: 0.004, curves: 5 });
  for (const y of [0.05, 0.09]) toy.ball([0.0065, 0.0095, 0.0065], "#b9743c", [-0.052, y, 0.045], { around: 7 });
  // Three keyholes: two of them look, and one says oh.
  for (const [name, { at: [x, y], size, color }] of Object.entries(KEYHOLES)) {
    toy.on(name, [x, y, FRONT], "safe").lathe([[0, 0], [size, 0], [size * 0.94, 0.0035], [size * 0.7, 0.0045], [0, 0.0045]], color, [x, y, FRONT - 0.001], { tilt: Math.PI / 2, around: 16 });
    const hole = size * 0.42;
    toy.add(new THREE.SphereGeometry(hole, 9, 6).scale(1, 1, 0.35), INK, [x, y + size * 0.17, FRONT + 0.0036], { stuff: "gloss" });
    toy.add(new THREE.CylinderGeometry(hole * 0.42, hole * 0.95, size * 0.78, 8).scale(1, 1, 0.3), INK, [x, y - size * 0.3, FRONT + 0.0036], { stuff: "gloss" });
    if (name !== "blue") toy.ball(size * 0.15, "#ffffff", [x - size * 0.15, y + size * 0.32, FRONT + 0.0056], { stuff: "gloss", around: 6 });
  }
  toy.on("safe");
  for (const side of [-1, 1]) toy.ball([0.0095, 0.0062, 0.0022], "#f58f7c", [side * 0.038, 0.0585, FRONT], { around: 9 });

  for (const side of [-1, 1]) toy.on(side < 0 ? "left arm" : "right arm", [side * 0.062, 0.066, 0.012], "safe").strand([[side * 0.058, 0.066, 0.012], [side * 0.074, 0.058, 0.019], [side * 0.077, 0.044, 0.025]], (along) => 0.0092 + along * 0.0026, "#c98144", { segments: 4, sides: 6 }).ball(0.0125, "#c98144", [side * 0.077, 0.042, 0.026], { around: 7 });

  // Whoever is on top of a warm thing is a cat.
  const top: Where = [0.004, 0.126, 0];
  toy.on("cat", top, "safe");
  const cat = new SoftBody([
    { at: [0.012, 0.14, -0.004], size: [0.043, 0.021, 0.028] },
    { at: [-0.026, 0.143, 0.012], size: [0.0245, 0.0205, 0.022], melt: 0.008 },
    { from: [-0.036, 0.156, 0.012], to: [-0.0445, 0.176, 0.011], fat: [0.0095, 0.0045], melt: 0.005 },
    { from: [-0.016, 0.158, 0.012], to: [-0.0085, 0.1765, 0.011], fat: [0.0095, 0.0045], melt: 0.005 },
    { at: [-0.027, 0.135, 0.028], size: [0.012, 0.0085, 0.0085], color: "#fff0d8", melt: 0.006 },
  ], 0.0108, CAT);
  toy.body(cat);
  for (const x of [0.004, 0.019, 0.034]) toy.strand([[x, 0.1525 - (x - 0.012) ** 2 * 7, 0.018], [x + 0.002, 0.1605 - (x - 0.012) ** 2 * 9, 0.002], [x, 0.155 - (x - 0.012) ** 2 * 7, -0.018]], 0.0026, "#cf6322", { segments: 4, sides: 4 });
  for (const x of [-0.036, -0.0175]) toy.smile(cat.touch([x, 0.1455, 0]), 0.0042, INK, { thick: 0.26 });
  toy.stick(new THREE.SphereGeometry(0.0026, 6, 4), "#e8697a", cat.touch([-0.027, 0.139, 0]));
  toy.on("tail", [0.05, 0.138, 0.012], "cat").strand([[0.046, 0.138, 0.004], [0.057, 0.134, 0.026], [0.05, 0.116, 0.053], [0.048, 0.1, 0.0565], [0.053, 0.091, 0.0585]], (along) => 0.0078 - along * 0.0016, CAT, { segments: 9, sides: 6 }).ball(0.0072, "#fff0d8", [0.053, 0.0905, 0.0585], { around: 7 });

  toy.on("safe").print([0.092, 0.074], [250, 200], writing(["keys:", "me, my sister,", "the duck.", "Any two."], "#8c3f24", "#fff0cd"), [0, 0.07, -0.0478], { turn: Math.PI });

  return toy.finish((joint, { life, trick }) => {
    // Shaken three times, slowly enough to hear them.
    const shaken = hold(trick, 0, 2.1, 0.2);
    const sway = Math.sin(trick * Math.PI * 2 * 0.95) * shaken;
    joint("safe").rotation.z = sway * 0.13 + wobble(trick, 2.1) * 0.03;
    joint("safe").position.x += sway * 0.01;
    joint("safe").scale.set(1 + breathe(life, 0.005), 1 + breathe(life, 0.008), 1 + breathe(life, 0.005));
    const holds = hold(trick, 0.25, 3.6, 0.4);
    for (const [name, side] of [["left arm", -1], ["right arm", 1]] as const) {
      joint(name).rotation.set(-0.55 * holds, -side * 1.05 * holds, side * 0.35 * holds, "YXZ");
      joint(name).position.z += 0.028 * holds;
    }
    joint("blue").scale.set(1 + 0.16 * shaken, 1 + 0.35 * shaken, 1);
    for (const name of ["red", "yellow"]) joint(name).scale.setScalar(1 + 0.12 * shaken);
    joint("cat").rotation.z = -sway * 0.2;
    joint("cat").scale.y = 1 + breathe(life, 0.05, 4.4);
    joint("tail").rotation.z = breathe(life, 0.12, 5.1) + rise(trick, 2.2, 2.6) * (1 - rise(trick, 3, 3.6)) * 0.3;
  }, { seconds: 3.8, still: 0.75, isStill });
};
