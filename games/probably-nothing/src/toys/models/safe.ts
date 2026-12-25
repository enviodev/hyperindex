import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import type { Where } from "../soft-body.ts";
import { hold, INK, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [GREEN, DOOR, DIAL, SILVER, CREAM] = ["#38a57c", "#55bf98", SUNLIT.black, SUNLIT.silver, "#fff3dc"] as const;
const DOWN = 0.014;
const MIDDLE = DOWN + 0.08;
/** The front of the door. */
const FRONT = 0.0695;
const KEYHOLES = [-0.018, 0.018].map((x): Where => [x, MIDDLE - 0.044, FRONT]);

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  const walls = roundedShape(0.17, 0.16, 0.024);
  walls.holes.push(roundedShape(0.136, 0.126, 0.012));
  toy.on("safe", [0, 0, 0]).slab(walls, 0.12, GREEN, [0, MIDDLE, 0.004], { round: 0.006, curves: 4 }).slab(roundedShape(0.166, 0.156, 0.022), 0.012, GREEN, [0, MIDDLE, -0.054], { curves: 4 });
  toy.box([0.136, 0.126, 0.004], 0.0015, CREAM, [0, MIDDLE, -0.046]).box([0.134, 0.006, 0.09], 0.002, CREAM, [0, MIDDLE - 0.006, 0]);
  for (const x of [-0.052, 0.052]) toy.box([0.034, 0.024, 0.09], 0.006, DIAL, [x, 0.012, 0]);
  for (const [x, y] of [[-0.036, 0.022], [0.004, 0.022], [0.042, 0.022], [-0.02, -0.042], [0.026, -0.042]] as const) {
    toy.lathe([[0, 0], [0.0185, 0], [0.02, 0.004], [0.0185, 0.008], [0, 0.009]].slice(1) as [number, number][], "#e2a65c", [x, MIDDLE + y, 0.012], { tilt: Math.PI / 2 - 0.15, around: 12 });
    for (const [dx, dy] of [[-0.009, 0.007], [0.004, 0.011], [0.011, 0], [-0.001, 0], [-0.01, -0.006], [0.004, -0.011]] as const) toy.add(new THREE.OctahedronGeometry(0.0036), "#7a4a2c", [x + dx, MIDDLE + y + dy, 0.0205]);
  }
  for (const y of [-0.04, 0.04]) toy.lathe([[0, -0.014], [0.006, -0.014], [0.0075, -0.012], [0.0075, 0.012], [0.006, 0.014], [0, 0.014]], SILVER, [-0.0735, MIDDLE + y, 0.066], { around: 10 });

  toy.on("door", [-0.066, MIDDLE, 0.062], "safe").slab(roundedShape(0.134, 0.124, 0.013), 0.014, DOOR, [0, MIDDLE, 0.0625], { round: 0.004, curves: 3 });
  toy.lathe([[0, 0], [0.029, 0], [0.0295, 0.004], [0.0275, 0.0065], [0.014, 0.0068], [0.013, 0.013], [0.0115, 0.0145], [0, 0.0145]], DIAL, [-0.012, MIDDLE + 0.016, FRONT - 0.001], { tilt: Math.PI / 2, around: 28 });
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    toy.add(new THREE.BoxGeometry(0.0024, i % 3 ? 0.0055 : 0.0085, 0.0012), SUNLIT.white, [-0.012 + Math.sin(angle) * 0.0215, MIDDLE + 0.016 + Math.cos(angle) * 0.0215, FRONT + 0.006], { lean: -angle });
  }
  toy.add(new THREE.BoxGeometry(0.0028, 0.01, 0.0014), SUNLIT.white, [-0.012, MIDDLE + 0.022, FRONT + 0.0138]);
  const hub: Where = [0.043, MIDDLE + 0.016, FRONT + 0.008];
  toy.on("handle", hub, "door").ball([0.0085, 0.0085, 0.007], SILVER, hub, { around: 10 });
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    const end: Where = [hub[0] + Math.sin(angle) * 0.0195, hub[1] + Math.cos(angle) * 0.0195, hub[2]];
    toy.strand([hub, end], 0.0034, SILVER, { segments: 1, sides: 6 }).ball(0.0055, SILVER, end, { around: 8 });
  }
  for (const at of KEYHOLES) {
    toy.on("door").lathe([[0, 0], [0.0105, 0], [0.0105, 0.0015], [0.009, 0.0028], [0, 0.0028]], SILVER, [at[0], at[1], FRONT - 0.001], { tilt: Math.PI / 2, around: 12 });
    toy.ball([0.0036, 0.0036, 0.001], INK, [at[0], at[1] + 0.002, FRONT + 0.0018], { around: 8 }).add(new THREE.BoxGeometry(0.0032, 0.0075, 0.0016), INK, [at[0], at[1] - 0.0025, FRONT + 0.0016]);
  }
  toy.on("safe").print([0.12, 0.09], [240, 180], writing(["2 keys:", "one for me,", "one for the duck"], "#3a2a20", CREAM), [0, MIDDLE, -0.0604], { turn: Math.PI });

  // Mine is red. Hers has her head on it.
  const [mine, hers] = KEYHOLES as [Where, Where];
  const key = (name: string, [x, y, z]: Where, color: string) => toy.on(name, [x, y, z], "door").strand([[x, y, z - 0.004], [x, y, z + 0.03]], 0.0036, color, { segments: 1, sides: 8 });
  key("my key", mine, "#d8402f").ring(0.0125, 0.0045, "#d8402f", [mine[0], mine[1], mine[2] + 0.034], { around: 12 });
  const [x, y, z] = [hers[0], hers[1], hers[2] + 0.036];
  key("her key", hers, "#ffcb36").ball(0.0155, "#ffcb36", [x, y, z], { around: 12 }).ball([0.0085, 0.0034, 0.0085], "#f28a2c", [x, y - 0.003, z + 0.016], { around: 8 });
  for (const side of [-1, 1]) toy.ball(0.0024, INK, [x + side * 0.0062, y + 0.0045, z + 0.0132], { around: 5 });

  return toy.finish((joint, { trick }) => {
    const turnsKey = (name: string, comes: number, turns: number) => {
      const is = hold(trick, comes, 2.95, 0.2);
      const one = joint(name);
      one.scale.setScalar(Math.max(0.001, is));
      one.position.z += 0.03 * (1 - is);
      one.rotation.z = -1.5 * hold(trick, turns, 2.8, 0.2);
    };
    turnsKey("my key", 0.02, 0.25);
    turnsKey("her key", 0.75, 1);
    // One key only rattles it.
    joint("safe").rotation.z = 0.03 * Math.sin((trick - 0.45) * 42) * hold(trick, 0.45, 0.72, 0.1);
    joint("handle").rotation.z = -2.1 * hold(trick, 1.2, 2.75, 0.25);
    joint("door").rotation.y = -1.85 * hold(trick, 1.4, 2.7, 0.35);
  }, { seconds: 3, still: 2, isStill });
};
