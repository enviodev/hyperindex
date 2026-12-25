import * as THREE from "three";
import { hold, SoftToy, SUNLIT, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [TUNGSTEN, SHELF, CREAM, SPLINTER] = [SUNLIT.steel, "#e27a34", "#f3e2bf", "#f7c78e"] as const;
const [SIDE, HIGH, DEEP] = [0.04, 0.026, 0.084];
/** The shelf lies on two legs, and each half of it hangs down from there. */
const [END, TOP, SAGS] = [0.096, 0.078, 0.26];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  for (const side of [-1, 1]) toy.on("all").box([0.024, TOP - HIGH + 0.002, DEEP - 0.012], 0.005, CREAM, [side * (END - 0.018), (TOP - HIGH) / 2 - 0.004, 0]);
  // Broken as wood breaks: each tooth of one half was in a gap of the other.
  const crack = [[0.004, TOP], [-0.007, TOP - 0.007], [0.006, TOP - 0.0125], [-0.006, TOP - 0.0195], [0.002, TOP - HIGH]] as const;
  for (const side of [-1, 1]) {
    const [x, y] = [side * (END - 0.018), TOP - HIGH];
    const half = [...crack.map(([across, up]) => [across + side * 0.003, up] as const), [side * END, TOP - HIGH] as const, [side * END, TOP] as const].map(([across, up]) => new THREE.Vector2(across - x, up - y));
    toy.on(side < 0 ? "left" : "right", [x, y, 0]).slab(new THREE.Shape(half), DEEP, SHELF, [x, y, 0], { round: 0.0025, lean: side * SAGS });
    toy.add(new THREE.ConeGeometry(0.0034, 0.024, 6), SPLINTER, [side * 0.006, TOP - 0.03 + side * 0.004, DEEP / 2 - 0.002], { lean: side * 1.05, tilt: 0.5 });
  }
  toy.on("left").print([0.066, 0.05], [250, 180], writing(["it was a", "good shelf"], CREAM), [-0.041, TOP - HIGH - 0.0112, 0], { tilt: Math.PI / 2, lean: -SAGS });
  const middle = TOP - 0.021 + SIDE / 2;
  toy.on("cube", [0, middle, 0]).box([SIDE, SIDE, SIDE], 0.0016, TUNGSTEN, [0, middle, 0.008], { turn: 0.3 })
    .print([SIDE * 0.9, SIDE * 0.34], [190, 70], writing(["tungsten"], CREAM), [Math.sin(0.3) * (SIDE / 2 + 0.0004), middle, 0.008 + Math.cos(0.3) * (SIDE / 2 + 0.0004)], { turn: 0.3 });

  return toy.finish((joint, { trick }) => {
    // Three pulls. The last one moves it by as much as a finger is wide, and lets go.
    const pulls = [0, 0.55, 1.1].reduce((sum, at, i) => sum + hold(trick, at + 0.02, at + 0.5, 0.18) * (i + 1), 0) / 3;
    const drops = wobble(trick, 1.62, 3.2);
    joint("cube").position.y += 0.009 * pulls - 0.003 * drops;
    joint("cube").rotation.z = 0.05 * pulls;
    for (const [name, side] of [["left", -1], ["right", 1]] as const) joint(name).rotation.z = side * (0.09 * drops - 0.06 * pulls);
    joint("all").position.y += Math.max(0, 0.03 * drops);
  }, { seconds: 2.8, still: 1.4, isStill });
};
