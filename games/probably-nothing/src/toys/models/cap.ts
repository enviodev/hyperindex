import * as THREE from "three";
import { SoftBody } from "../soft-body.ts";
import { blink, breathe, INK, rise, SoftToy, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [LEMON, WHITE, NAVY, GOLD, WOOL] = ["#ffdc45", "#fffaf0", "#35549c", "#f2b52a", "#b0713f"];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const lemon = new SoftBody([
    { at: [0, 0.05, 0], size: [0.061, 0.049, 0.05] },
    { from: [0.045, 0.052, 0], to: [0.078, 0.055, 0], fat: [0.024, 0.0095], melt: 0.022 },
    { from: [-0.045, 0.05, 0], to: [-0.069, 0.05, 0], fat: [0.024, 0.0125], melt: 0.022 },
  ], 0.0145, LEMON, [{ at: [-0.038, 0.038, 0.036], radius: 0.021, color: "#ff9a5c" }, { at: [0.038, 0.038, 0.036], radius: 0.021, color: "#ff9a5c" }]);
  toy.on("lemon", [0, 0, 0]).body(lemon);
  toy.on("eyes", [0, 0.054, 0.049], "lemon").eye(lemon.touch([-0.021, 0.0535, 0]), 0.0112).eye(lemon.touch([0.021, 0.0535, 0]), 0.0112);
  // Chin up, and one corner of the mouth as well.
  toy.on("lemon").smile(lemon.touch([0.002, 0.0405, 0]), 0.0085, INK, { roll: 0.22 });
  for (const side of [-1, 1]) toy.ball([0.0155, 0.0105, 0.0185], "#f2bf2a", [side * 0.022, 0.0088, 0.024], { around: 8 });
  for (const [name, side] of [["left arm", -1], ["right arm", 1]] as const) toy.on(name, [side * 0.055, 0.042, 0.022], "lemon").strand([[side * 0.052, 0.042, 0.02], [side * 0.064, 0.036, 0.031], [side * 0.067, 0.026, 0.037]], 0.0078, "#f2bf2a", { segments: 4, sides: 6 }).ball(0.0112, "#f2bf2a", [side * 0.067, 0.0245, 0.0375], { around: 7 });

  // It was made for a much smaller head.
  toy.on("cap", [0, 0.09, 0.002], "lemon");
  const crown = new SoftBody([{ at: [0, 0.123, 0], size: [0.048, 0.0185, 0.046] }, { from: [0, 0.098, 0.002], to: [0, 0.113, 0.001], fat: [0.033, 0.034], melt: 0.01 }], 0.0135, WHITE);
  toy.body(crown);
  toy.lathe([[0.0325, -0.0085], [0.0355, -0.0075], [0.0365, 0.0075], [0.034, 0.0085]], NAVY, [0, 0.1, 0.002], { around: 20 });
  toy.lathe([[0.0362, -0.0028], [0.0378, -0.0018], [0.0378, 0.0008], [0.0362, 0.0018]], GOLD, [0, 0.0975, 0.002], { around: 20 });
  toy.ball([0.034, 0.0045, 0.0235], NAVY, [0, 0.0915, 0.0345], { tilt: 0.36, around: 13 });
  toy.ball([0.0185, 0.0175, 0.0045], "#fff1cf", [0, 0.1205, 0.0435], { tilt: -0.22, around: 14 });
  toy.print([0.03, 0.0285], [120, 114], anchor, [0, 0.1215, 0.0488], { tilt: -0.22 });
  toy.ball([0.0085, 0.006, 0.0085], GOLD, [0, 0.1455, 0], { around: 8 });
  // The ears are Morgan's.
  for (const [name, side] of [["left ear", -1], ["right ear", 1]] as const) {
    toy.on(name, [side * 0.035, 0.104, 0], "cap").ball([0.0195, 0.0195, 0.0085], WOOL, [side * 0.0515, 0.106, 0], { around: 11 }).ball([0.0125, 0.0125, 0.0045], "#ffc7a0", [side * 0.0525, 0.1055, 0.0062], { around: 9 });
  }
  toy.on("lemon").print([0.066, 0.042], [250, 140], writing(["MORGAN", "not allowed", "to give advice"], "#35549c", "#fffaf0"), [0, lemon.touch([0, 0.05, 0], [0, -1, 0]).at.y - 0.0014, 0], { tilt: Math.PI / 2 });

  return toy.finish((joint, { life, trick }) => {
    const salutes = rise(trick, 0.05, 0.45) * (1 - rise(trick, 2.6, 3));
    const arm = joint("right arm");
    arm.rotation.set(-0.35 * salutes, 0, 2.75 * salutes + breathe(life, 0.05));
    arm.position.add(new THREE.Vector3(-0.002 * salutes, 0.028 * salutes, 0.012 * salutes));
    joint("left arm").rotation.z = -breathe(life, 0.05);
    joint("lemon").scale.set(1 - salutes * 0.03, 1 + salutes * 0.05 + breathe(life, 0.009), 1 - salutes * 0.03);
    joint("lemon").rotation.x = -0.06 * salutes;
    // It holds for a second. Then the cap does what it always does.
    const slides = rise(trick, 0.95, 1.4) * (1 - rise(trick, 3, 3.6));
    joint("cap").position.add(new THREE.Vector3(0, -0.0245 * slides, 0.0155 * slides));
    joint("cap").rotation.set(0.5 * slides, 0, -0.06 + slides * 0.1 + wobble(trick, 1.4) * 0.05 + breathe(life, 0.012, 4.1));
    for (const [name, side] of [["left ear", -1], ["right ear", 1]] as const) joint(name).rotation.z = side * (breathe(life, 0.05, 2.8) + wobble(trick, 1.35) * 0.35);
    joint("eyes").scale.y = blink(life, 4.4);
  }, { seconds: 3.9, still: 1.75, isStill });
};

function anchor(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.strokeStyle = "#eaa614";
  context.lineWidth = 10;
  const [x, y] = [width / 2, height / 2];
  context.beginPath();
  context.arc(x, y - 36, 9, 0, Math.PI * 2);
  context.moveTo(x, y - 26);
  context.lineTo(x + 1, y + 42);
  context.moveTo(x - 20, y - 12);
  context.lineTo(x + 21, y - 14);
  context.moveTo(x - 38, y + 10);
  context.quadraticCurveTo(x - 34, y + 42, x, y + 43);
  context.quadraticCurveTo(x + 36, y + 40, x + 38, y + 8);
  context.stroke();
}
