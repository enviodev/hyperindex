import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const FUR = "#d69a5c";
const [HAT, SCARF, YELLOW] = ["#4f9f78", "#e2453b", "#ffcb36"];
const DUCK: Where = [-0.041, 0.112, -0.052];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  toy.on("loaf", [0, 0, 0]);
  toy.body(new SoftBody([
    { at: [-0.028, 0.058, -0.034], size: [0.054, 0.046, 0.066], turn: 0.55, boxy: 0.22 },
    ...([[0.022, 0.014], [-0.044, 0.006], [0.004, -0.076], [-0.074, -0.058]] as const).map(([x, z]) => ({ from: [x, 0.03, z] as const, to: [x, 0.0135, z + 0.004] as const, fat: [0.017, 0.0165] as const, melt: 0.012, color: "#b87b45" })),
  ], 0.0136, FUR));

  toy.on("head", [0, 0.075, 0], "loaf");
  const head = new SoftBody([
    { at: [0, 0.091, 0.012], size: [0.051, 0.042, 0.043], boxy: 0.28 },
    // As blunt as the end of a loaf, which is what makes it one and not a bear.
    { at: [0, 0.079, 0.056], size: [0.0365, 0.031, 0.031], boxy: 0.55, melt: 0.014 },
    { at: [-0.049, 0.122, 0.004], size: [0.0125, 0.0125, 0.0085], melt: 0.008 },
    { at: [0.049, 0.122, 0.004], size: [0.0125, 0.0125, 0.0085], melt: 0.008 },
  ], 0.0122, FUR, [{ at: [-0.043, 0.078, 0.046], radius: 0.0165, color: "#f09a80" }, { at: [0.043, 0.078, 0.046], radius: 0.0165, color: "#f09a80" }, { at: [0, 0.106, 0.088], radius: 0.032, color: "#a2643a" }]);
  toy.body(head);
  // Small eyes with heavy lids: it has seen this before.
  toy.on("eyes", [0, 0.1035, 0.045], "head").eye(head.touch([-0.036, 0.103, 0]), 0.0124).eye(head.touch([0.036, 0.103, 0]), 0.0124);
  toy.on("lids", [0, 0.111, 0.045], "head");
  for (const x of [-0.036, 0.036]) toy.stick(new THREE.SphereGeometry(0.0128, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.06, 0.62, 0.72), "#b87b45", head.touch([x, 0.1085, 0]), { roll: -x * 1.5 });
  toy.on("nose", [0, 0.1, 0.08], "head").stick(new THREE.SphereGeometry(1, 12, 7).scale(0.0215, 0.0095, 0.006), "#8a4f33", head.touch([0, 0.0985, 0]));
  for (const x of [-0.0105, 0.0105]) toy.ball([0.0048, 0.0032, 0.002], INK, [x, 0.0985, head.touch([0, 0.0985, 0]).at.z + 0.0052], { lean: -x * 40, around: 7 });
  const lip = head.touch([0, 0.074, 0]).at.z;
  toy.on("mouth", [0, 0.074, lip], "head").strand([[0, 0.0895, lip + 0.001], [0, 0.0755, lip + 0.001]], 0.0013, INK, { segments: 1, sides: 4 }).strand([[-0.0155, 0.0785, lip + 0.0004], [-0.0085, 0.0722, lip + 0.0008], [0, 0.0752, lip + 0.001], [0.0085, 0.0722, lip + 0.0008], [0.0155, 0.0785, lip + 0.0004]], 0.0014, INK, { segments: 8, sides: 4 });

  toy.on("hat", [0, 0.131, 0.002], "head");
  const hat: Where = [0.002, 0.1325, 0.002];
  toy.lathe([[0.02, -0.004], [0.042, 0.001], [0.0475, 0.006], [0.042, 0.0065], [0.029, 0.005], [0.0265, 0.026], [0.018, 0.036], [0, 0.031]], HAT, hat, { tilt: -0.06, lean: -0.09, around: 20 });
  toy.lathe([[0.0295, 0.006], [0.0315, 0.0075], [0.0305, 0.0145], [0.028, 0.0155]], "#7b4a2b", hat, { tilt: -0.06, lean: -0.09, around: 16 });
  toy.lathe([[0, 0], [0.0072, 0], [0.0055, 0.004], [0, 0.005]], YELLOW, [0.004, 0.1445, 0.0325], { tilt: 1.42, stuff: "gloss", around: 7 });

  // The scarf, with its corner on its back, as scouts have it, and two ends in front.
  toy.on("scarf", [0, 0.05, 0.03], "loaf").add(new THREE.TorusGeometry(0.039, 0.0095, 6, 18).scale(1, 0.92, 1), SCARF, [-0.004, 0.058, 0.014], { tilt: Math.PI / 2 - 0.42 });
  toy.ball([0.0105, 0.0095, 0.0095], YELLOW, [-0.001, 0.0425, 0.051], { around: 8 });
  for (const side of [-1, 1]) toy.strand([[-0.001 + side * 0.003, 0.041, 0.052], [side * 0.012, 0.029, 0.057], [side * 0.019, 0.015, 0.057]], (along) => 0.0045 + 0.0062 * along * (1 - along * 0.35), SCARF, { segments: 3, sides: 5 });

  // The one who sits there.
  const [x, y, z] = DUCK;
  toy.on("duck", DUCK, "loaf").ball([0.021, 0.0165, 0.024], YELLOW, [x, y + 0.004, z], { turn: 0.4, around: 10 }).ball(0.0165, YELLOW, [x + 0.004, y + 0.0275, z + 0.006], { around: 10 }).ball([0.0085, 0.0035, 0.0085], "#f28a2c", [x + 0.0105, y + 0.0245, z + 0.0215], { turn: 0.4, around: 7 }).ball([0.006, 0.01, 0.0045], YELLOW, [x - 0.008, y + 0.0065, z - 0.0225], { tilt: 0.7, around: 6 });
  for (const [dx, dz] of [[-0.0035, 0.021], [0.0165, 0.0125]] as const) toy.ball(0.0027, INK, [x + dx, y + 0.031, z + dz], { stuff: "gloss", around: 6 });
  toy.strand([[x + 0.003, y + 0.042, z + 0.004], [x + 0.001, y + 0.05, z], [x - 0.004, y + 0.052, z + 0.001]], 0.0016, YELLOW, { segments: 3, sides: 4 });
  toy.print([0.046, 0.026], [230, 130], writing(["seat taken"], "#b8372c", "#fff3cf"), [x + 0.015, y + 0.009, z - 0.0275], { turn: Math.PI - 0.58, tilt: -0.5 });

  const BREATH: Where = [0, 0.094, 0.08];
  for (const [i, side] of [-1, 0, 1].entries()) toy.on(`breath ${i}`, BREATH).ball([0.0095, 0.0075, 0.0075], "#ffffff", [BREATH[0] + side * 0.003, BREATH[1], BREATH[2]], { around: 7 });

  return toy.finish((joint, { life, trick }) => {
    // In quickly, and out for as long as it likes.
    const filled = rise(trick, 0.15, 0.8) * (1 - rise(trick, 1.1, 3.4)) - 0.55 * rise(trick, 1.5, 3.4) * (1 - rise(trick, 3.7, 4.6));
    const calm = hold(trick, 0.9, 4.3, 0.5);
    joint("loaf").scale.set(1 + filled * 0.045 + breathe(life, 0.006, 5.2), 1 + filled * 0.07 + breathe(life, 0.012, 5.2), 1 + filled * 0.045);
    joint("nose").scale.setScalar(1 - 0.28 * hold(trick, 0, 0.35, 0.12) + filled * 0.08);
    joint("nose").position.z -= 0.0025 * hold(trick, 0, 0.35, 0.12);
    joint("head").rotation.x = -filled * 0.06;
    joint("eyes").scale.y = Math.min(blink(life, 7.3), 1 - 0.9 * calm);
    joint("lids").position.y -= 0.0055 * calm;
    joint("mouth").scale.setScalar(1 + calm * 0.12);
    joint("duck").position.y += filled * 0.003;
    joint("duck").rotation.z = breathe(life, 0.03, 5.2);
    for (let i = 0; i < 3; i++) {
      const gone = rise(trick, 1.3 + i * 0.45, 3.1 + i * 0.45);
      const puff = joint(`breath ${i}`);
      puff.position.add(new THREE.Vector3((i - 1) * 0.02 * gone, 0.012 * gone, 0.042 * gone));
      puff.scale.setScalar(Math.max(0.001, Math.sin(Math.PI * gone) * (0.8 + gone * 0.6)));
    }
  }, { seconds: 4.7, still: 2.3, isStill, turn: 0.4 });
};
