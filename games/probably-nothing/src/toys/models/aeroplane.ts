import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [TIN, CARD, WOOD, RED, DUCK] = ["#7fd3b6", "#eab870", "#c98a4b", "#e8503f", "#ffcb36"];
const HUB: Where = [0, 0.0725, 0.071];
const BELL: Where = [0.021, 0.107, 0.037];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const tin = new SoftBody([
    { at: [0, 0.075, 0.012], size: [0.047, 0.042, 0.055] },
    { from: [0, 0.08, -0.02], to: [0, 0.094, -0.078], fat: [0.034, 0.0125], melt: 0.02 },
    { at: [0, 0.122, -0.012], size: [0.022, 0.026, 0.025], isHole: true, color: "#4f9f88", melt: 0.008 },
  ], 0.0165, TIN, [{ at: [-0.032, 0.066, 0.05], radius: 0.02, color: "#ff9d8a" }, { at: [0.032, 0.066, 0.05], radius: 0.02, color: "#ff9d8a" }]);
  toy.on("plane", [0, 0, 0]).body(tin);

  // It has a face, and in the middle of it a spoon from the kitchen.
  toy.on("eyes", [0, 0.0935, 0.052], "plane").eye(tin.touch([-0.0225, 0.0935, 0]), 0.0112).eye(tin.touch([0.0225, 0.0935, 0]), 0.0112);
  toy.on("lids", [0, 0.1, 0.052], "plane");
  for (const x of [-0.0225, 0.0225]) toy.stick(new THREE.SphereGeometry(0.0132, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.05, 0.7, 0.72), "#5fb89b", tin.touch([x, 0.0975, 0]), { roll: -x * 8 });
  toy.on("plane").smile(tin.touch([0, 0.056, 0]), 0.0078, INK);
  toy.on("spoon", HUB, "plane").ball([0.0085, 0.0085, 0.0065], RED, HUB, { stuff: "gloss", around: 9 });
  const [hx, hy, hz] = HUB;
  toy.strand([[hx + 0.052, hy + 0.005, hz], [hx - 0.03, hy - 0.003, hz]], 0.0036, WOOD, { segments: 1, sides: 6 }).ball([0.0185, 0.0125, 0.0045], WOOD, [hx - 0.045, hy - 0.0045, hz], { lean: 0.1, around: 11 }).ball([0.0125, 0.0078, 0.002], "#a86c34", [hx - 0.0455, hy - 0.0045, hz + 0.0038], { lean: 0.1, around: 9 });

  // Wings that were part of a parcel.
  toy.on("wings", [0, 0.078, 0], "plane");
  for (const side of [-1, 1]) toy.slab(roundedShape(0.068, 0.04, 0.019), 0.0085, CARD, [side * 0.063, 0.079, 0.003], { tilt: Math.PI / 2, lean: side * 0.16, round: 0.003, curves: 4 });
  toy.on("plane").slab(roundedShape(0.068, 0.024, 0.0115), 0.006, CARD, [0, 0.097, -0.073], { tilt: Math.PI / 2, curves: 3 });
  toy.slab(new THREE.Shape().moveTo(-0.017, 0).lineTo(0.013, 0).quadraticCurveTo(0.009, 0.034, -0.009, 0.036).quadraticCurveTo(-0.022, 0.034, -0.017, 0), 0.007, RED, [0, 0.1, -0.071], { turn: -Math.PI / 2, curves: 4 });
  for (const side of [-1, 1]) toy.print([0.036, 0.0205], [118, 68], writing(["ero"], "#d8402f"), [side * 0.0395, 0.0915, -0.024], { turn: side * (Math.PI / 2 + 0.2), tilt: -0.34 });
  // The first letter has come off, but for a thread.
  toy.on("letter", [0, 0.09, -0.088], "plane").strand([[0, 0.091, -0.087], [0.002, 0.074, -0.0885]], 0.0008, "#fff1d6", { segments: 1, sides: 3 });
  toy.strand([[0.0125, 0.045, -0.0885], [0.002, 0.075, -0.0885], [-0.0085, 0.045, -0.0885]], 0.0032, RED, { segments: 6, sides: 4 }).strand([[0.0085, 0.056, -0.0885], [-0.0045, 0.056, -0.0885]], 0.0026, RED, { segments: 1, sides: 4 });

  // Underneath it is still what it was.
  const wheels: readonly Where[] = [[0, 0.0235, 0.034], [0, 0.0235, -0.026]];
  for (const [i, wheel] of wheels.entries()) {
    const [x, y, z] = wheel;
    toy.on(`wheel ${i}`, wheel, "plane").add(new THREE.TorusGeometry(0.0185, 0.005, 5, 13), "#8a4f2f", wheel, { turn: Math.PI / 2 }).ball([0.006, 0.0065, 0.0065], "#ffd257", wheel, { around: 7 });
    for (const lean of [0, Math.PI / 3, (Math.PI * 2) / 3]) toy.strand([[x, y + Math.cos(lean) * 0.017, z + Math.sin(lean) * 0.017], [x, y - Math.cos(lean) * 0.017, z - Math.sin(lean) * 0.017]], 0.0012, "#fff1d6", { segments: 1, sides: 3 });
    toy.on("plane").strand([[-0.009, y, z], [-0.008, 0.043, z]], 0.0024, RED, { segments: 1, sides: 4 }).strand([[0.009, y, z], [0.008, 0.043, z]], 0.0024, RED, { segments: 1, sides: 4 });
  }
  toy.print([0.03, 0.03], [100, 100], (context, width, height) => {
    context.fillStyle = "#fff6df";
    context.beginPath();
    context.arc(width / 2, height / 2, width / 2, 0, Math.PI * 2);
    context.fill();
    writing(["2"], "#d8402f")(context, width, height);
  }, [0, 0.0315, 0.0035], { tilt: Math.PI / 2 });
  const crank: Where = [0, 0.045, 0.004];
  toy.on("pedals", crank, "plane").strand([[-0.0455, 0.045, 0.004], [0.0455, 0.045, 0.004]], 0.0026, "#8a4f2f", { segments: 1, sides: 4 });
  for (const side of [-1, 1]) toy.strand([[side * 0.045, 0.045, 0.004], [side * 0.045, 0.045 - side * 0.0125, 0.004]], 0.0028, "#8a4f2f", { segments: 1, sides: 4 });
  toy.on("pedal left", [-0.052, 0.0575, 0.004], "pedals").add(new THREE.BoxGeometry(0.0145, 0.0055, 0.0155), RED, [-0.052, 0.0575, 0.004]).on("pedal right", [0.052, 0.0325, 0.004], "pedals").add(new THREE.BoxGeometry(0.0145, 0.0055, 0.0155), RED, [0.052, 0.0325, 0.004]);
  toy.on("bell", BELL, "plane").add(new THREE.SphereGeometry(0.0098, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), "#ffcf3f", BELL, { stuff: "gloss", lean: -0.4 }).ball(0.0028, "#fff1d6", [BELL[0] + 0.0045, BELL[1] + 0.0105, BELL[2]], { stuff: "gloss", around: 6 });

  // The pilot sees everything twice.
  const seat: Where = [0, 0.108, -0.01];
  toy.on("duck", seat, "plane").ball([0.0205, 0.017, 0.021], DUCK, seat, { around: 9 }).ball(0.0205, DUCK, [0, 0.134, -0.006], { around: 11 }).ball([0.0098, 0.0042, 0.0105], "#f28a2c", [0, 0.1295, 0.0155], { around: 8 });
  for (const side of [-1, 1]) toy.add(new THREE.TorusGeometry(0.0078, 0.0026, 5, 11), "#8a4f2f", [side * 0.0088, 0.1395, 0.0118], { turn: side * 0.22 }).ball([0.0074, 0.0074, 0.0026], "#eafaff", [side * 0.0088, 0.1395, 0.0112], { stuff: "gloss", turn: side * 0.22, around: 9 }).ball([0.0034, 0.0042, 0.0018], INK, [side * 0.0082, 0.139, 0.0136], { stuff: "gloss", around: 6 });
  toy.add(new THREE.TorusGeometry(0.0205, 0.0024, 4, 16).scale(1, 1, 1), "#8a4f2f", [0, 0.1395, -0.006], { tilt: Math.PI / 2 });
  // A scarf, for the speed.
  toy.on("scarf", [0, 0.119, -0.022], "duck").add(new THREE.TorusGeometry(0.0155, 0.005, 5, 12), RED, [0, 0.119, -0.007], { tilt: Math.PI / 2 }).strand([[0.004, 0.119, -0.022], [0.007, 0.123, -0.036], [0.003, 0.118, -0.05], [0.007, 0.121, -0.06]], (along) => 0.0042 + along * 0.0025, RED, { segments: 6, sides: 4 });

  let turned = 0;
  return toy.finish((joint, { life, trick }) => {
    const pedals = hold(trick, 0.05, 3.1, 0.5);
    // Just under once a second, which is as fast as a duck can.
    turned = trick * Math.PI * 2 * 0.9;
    const up = rise(trick, 0.7, 1.9) * (1 - rise(trick, 2.7, 3.7));
    joint("plane").position.y += up * 0.05 + Math.sin(trick * 5) * 0.0025 * up;
    joint("plane").rotation.set(-0.1 * up, 0, Math.sin(trick * Math.PI) * 0.055 * up + breathe(life, 0.012, 4.2));
    joint("spoon").rotation.z = pedals > 0 ? turned : breathe(life, 0.08, 5.3) - 0.12;
    joint("pedals").rotation.x = pedals > 0 ? turned : 0;
    for (const side of ["left", "right"]) joint(`pedal ${side}`).rotation.x = -joint("pedals").rotation.x;
    for (let i = 0; i < 2; i++) joint(`wheel ${i}`).rotation.x = pedals > 0 ? turned * 0.5 : 0;
    joint("duck").rotation.z = Math.sin(turned) * 0.13 * pedals;
    joint("duck").position.y += breathe(life, 0.0008, 3) + Math.abs(Math.sin(turned)) * 0.002 * pedals;
    joint("bell").rotation.z = Math.sin((trick - 1.8) * Math.PI * 1.9) * 0.45 * hold(trick, 1.8, 2.9, 0.15);
    joint("letter").rotation.z = breathe(life, 0.13, 2.7) + up * 0.25;
    joint("scarf").rotation.set(0, breathe(life, 0.1, 3.3), 0);
    joint("eyes").scale.y = blink(life, 5.6);
    joint("lids").position.y += 0.005 * up;
  }, { seconds: 3.9, still: 2.25, isStill, turn: 0.85 });
};
