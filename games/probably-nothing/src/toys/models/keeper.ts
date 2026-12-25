import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import { SoftBody } from "../soft-body.ts";
import { blink, breathe, hold, SoftToy, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const BLUE = "#6aa8f4";
const DEEP = "#4378d4";
const GLASS = "#263a6e";
const SHINES = "#fff4d6";

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const pebble = new SoftBody([
    { at: [0, 0.079, 0], size: [0.069, 0.058, 0.05], boxy: 0.12 },
    ...([[-0.034, 0.02], [0.034, 0.02], [-0.034, -0.02], [0.034, -0.02]] as const).map(([x, z]) => ({ from: [x, 0.035, z] as const, to: [x * 1.05, 0.0165, z * 1.05] as const, fat: [0.0195, 0.0205] as const, melt: 0.012 })),
  ], 0.0145, BLUE);
  toy.on("keeper", [0, 0, 0]).body(pebble);
  // Toes, as a hippo has.
  for (const side of [-1, 1]) for (const toe of [-0.0095, 0, 0.0095]) toy.ball([0.0045, 0.0042, 0.003], "#e8f4ff", [side * 0.0357 + toe, 0.0065, 0.0405 - Math.abs(toe) * 0.24], { around: 6 });

  // Its face is a screen.
  toy.slab(roundedShape(0.092, 0.058, 0.024), 0.0125, "#eaf5ff", [0, 0.082, 0.0445], { round: 0.005, curves: 5 });
  toy.slab(roundedShape(0.08, 0.046, 0.019), 0.006, GLASS, [0, 0.082, 0.0495], { round: 0.002, curves: 5, stuff: "gloss" });
  toy.on("eyes", [0, 0.083, 0.053], "keeper");
  for (const side of [-1, 1]) toy.ball([0.0088, 0.0108, 0.0022], SHINES, [side * 0.0205, 0.083, 0.0527], { stuff: "gloss", around: 12 }).ball([0.0048, 0.0066, 0.0012], GLASS, [side * 0.0205 - 0.0008, 0.0818, 0.0547], { stuff: "gloss", around: 9 }).ball(0.0019, "#ffffff", [side * 0.0205 - 0.0026, 0.0852, 0.0552], { stuff: "gloss", around: 5 });
  toy.on("mouth", [0, 0.0715, 0.053], "keeper").add(new THREE.TorusGeometry(0.0055, 0.0012, 4, 8, Math.PI * 0.8).rotateZ(Math.PI * 1.1), SHINES, [0, 0.0735, 0.0528], { stuff: "gloss" });
  toy.on("keeper");
  for (const side of [-1, 1]) toy.ball([0.0058, 0.0036, 0.001], "#ff8f9c", [side * 0.0305, 0.0705, 0.0527], { stuff: "gloss", around: 8 });

  // Two round ears. They are its buttons, too.
  for (const side of [-1, 1]) {
    toy.on(side < 0 ? "left ear" : "right ear", [side * 0.043, 0.127, 0], "keeper").lathe([[0, 0], [0.0125, 0], [0.0215, 0.005], [0.0225, 0.0115], [0.017, 0.0175], [0, 0.019]], DEEP, [side * 0.042, 0.1235, 0], { lean: -side * 0.6, around: 13 }).lathe([[0.013, 0], [0.0125, 0.0035], [0, 0.004]], "#ffc9b8", [side * 0.0523, 0.139, 0], { lean: -side * 0.6, around: 10 });
    toy.on(side < 0 ? "left arm" : "right arm", [side * 0.064, 0.074, 0.014], "keeper").strand([[side * 0.062, 0.074, 0.014], [side * 0.076, 0.066, 0.022], [side * 0.078, 0.052, 0.028]], (along) => 0.0098 + along * 0.003, DEEP, { segments: 3, sides: 6 }).ball(0.0135, DEEP, [side * 0.078, 0.05, 0.029], { around: 7 });
  }

  // A pocket with a zip that is not quite shut.
  toy.on("keeper").slab(roundedShape(0.074, 0.05, 0.017), 0.014, DEEP, [0, 0.074, -0.044], { round: 0.005, curves: 4 });
  toy.add(new THREE.BoxGeometry(0.058, 0.0055, 0.004), "#ffd257", [0, 0.0895, -0.051]);
  for (let i = 0; i < 6; i++) toy.add(new THREE.BoxGeometry(0.0035, 0.0085, 0.005), "#fff0b8", [-0.025 + i * 0.01, 0.0895, -0.0505]);
  toy.on("zip", [-0.03, 0.0895, -0.053], "keeper").ring(0.0055, 0.0018, "#ffb52e", [-0.031, 0.0815, -0.054], { around: 9 });
  toy.on("paper", [0.004, 0.09, -0.049], "keeper").print([0.05, 0.038], [240, 182], writing(["not in", "here either"], "#3a5fae", "#fff6df"), [0.006, 0.1125, -0.0525], { turn: Math.PI, lean: 0.06, tilt: 0.1 });

  return toy.finish((joint, { life, trick }) => {
    // Both paws go to its ears, and only then it nods, twice.
    const squeezed = hold(trick, 0.05, 2.7, 0.35);
    for (const [name, side] of [["left", -1], ["right", 1]] as const) {
      const arm = joint(`${name} arm`);
      arm.rotation.set(-0.35 * squeezed, 0, side * (2.5 * squeezed + breathe(life, 0.05)));
      arm.position.add(new THREE.Vector3(side * 0.003 * squeezed, 0.032 * squeezed, -0.004 * squeezed));
      joint(`${name} ear`).scale.set(1 + 0.12 * squeezed, 1 - 0.3 * squeezed, 1 + 0.12 * squeezed);
    }
    const nod = hold(trick, 0.55, 1.35, 0.35) + hold(trick, 1.45, 2.25, 0.35);
    joint("keeper").rotation.x = nod * 0.2 + wobble(trick, 2.35) * 0.03;
    joint("keeper").scale.set(1 - breathe(life, 0.006), 1 + breathe(life, 0.009) - nod * 0.03, 1);
    joint("eyes").scale.y = Math.min(blink(life, 4.9), 1 - 0.88 * nod);
    joint("mouth").scale.setScalar(1 + 0.45 * squeezed);
    joint("paper").rotation.z = breathe(life, 0.03, 4);
    joint("zip").rotation.z = nod * 0.3 + breathe(life, 0.05, 2.7);
  }, { seconds: 3, still: 0.95, isStill });
};
