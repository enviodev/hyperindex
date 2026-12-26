import type * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, cord, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { COATS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { sway } from "./sight.ts";
import { yam } from "./the-yam.ts";

const POURS = { every: 4.4, from: 0.5, to: 2.8 };
/** On a coin that hangs from a string: the coin is behind, and what it is called after is in front. */
function onAString(name: string, long: number, draw: (add: (geometry: THREE.BufferGeometry, color: string) => void) => void): Promise<THREE.Group> {
  const bench = new Workbench(`${name} on a string`).add("gloss", put(turned(0.012, 0.012, long, 8, 0.003), 0, -long / 2, 0), "#5fa364");
  // From the pole, which is further back.
  bench.add("gloss", put(turned(0.012, 0.012, 0.22, 8, 0.003), 0, 0, -0.1, { tilt: Math.PI / 2 }), "#5fa364");
  for (const side of [-1, 1]) bench.add("gloss", ball(0.05, side * 0.05, -long + 0.02, 0.02, [1.3, 0.5, 0.6], 8), "#7cc46e");
  bench.add("gloss", put(turned(0.2, 0.2, 0.05, 28, 0.016), 0, -long - 0.2, 0, { tilt: Math.PI / 2 }), "#ffc83d");
  draw((geometry, color) => void bench.add("gloss", geometry.translate(0, -long - 0.2, 0.06), color));
  return bench.glue();
}
/** Money that is planted, and named after whatever is in the kitchen. */
export const plantsMoney = scene({
  still: 1.6,
  looksAt: 1.05,
  make: async () => {
    const frame = new Workbench("frame for beans").add("wood", put(turned(0.03, 0.03, 1.7, 12, 0.008), 0.12, 1.92, -0.25, { lean: Math.PI / 2 })).add("wood", put(board(1.75, 0.24, 0.55, 0.03), 0.12, 0.12, -0.15)).add("felt", put(board(1.62, 0.06, 0.44, 0.02), 0.12, 0.25, -0.15), "#8a5f4c");
    for (const x of [-0.7, 0.94]) frame.add("wood", put(turned(0.035, 0.035, 1.95, 12, 0.01), x, 0.97, -0.25));
    for (let i = 0; i < 4; i++) {
      const x = -0.42 + i * 0.36;
      frame.add("felt", cord([[x, 0.25, -0.2], [x + 0.06, 0.9, -0.24], [x - 0.04, 1.5, -0.26], [x, 1.92, -0.25]], 0.018, 16), "#5fa364");
      for (const y of [0.45, 0.8, 1.2, 1.6]) frame.add("felt", ball(0.06, x + (y * 10 % 2 < 1 ? 0.08 : -0.08), y, -0.22, [1.4, 0.6, 0.6], 8), "#7cc46e");
    }
    const can = new Workbench("gardener's watering can").add("gloss", put(turned(0.12, 0.14, 0.22, 20, 0.03), 0, 0, 0), "#6fb4ee").add("gloss", put(turned(0.03, 0.04, 0.28, 12, 0.01), 0, 0, 0, { lean: -0.95 }).translate(0.2, 0.05, 0), "#6fb4ee").add("gloss", ball(0.06, 0.33, 0.15, 0, [0.8, 1, 1]), "#ffc62e");
    const rain = new Workbench("rain from a can");
    for (let i = 0; i < 6; i++) rain.add("gloss", ball(0.026, ((i * 7) % 5) * 0.03 - 0.06, -i * 0.09, (i % 3) * 0.03, [1, 1.4, 1], 8), "#8ec8f0");
    const [stand, lemon, sushi, cake, small, pail, drops] = await Promise.all([
      frame.glue(),
      onAString("lemon", 0.32, (add) => {
        add(ball(0.13, 0, 0, 0, [1.25, 1, 0.6]).rotateZ(0.4), "#fff27a");
        add(ball(0.045, 0.16, 0.07, 0), "#fff27a");
        add(ball(0.05, -0.12, 0.09, 0.01, [1.3, 0.5, 0.5], 8), PAINT.green);
      }),
      onAString("sushi", 0.55, (add) => {
        add(put(board(0.26, 0.12, 0.12, 0.05), 0, -0.05, 0), "#ffffff");
        add(put(board(0.3, 0.09, 0.13, 0.04), 0, 0.04, 0.005), "#ff8f6b");
        add(put(board(0.07, 0.2, 0.15, 0.015), 0, -0.01, 0.005), "#3a4a4a");
      }),
      onAString("cake", 0.38, (add) => {
        add(put(turned(0.13, 0.12, 0.13, 20, 0.02), 0, -0.05, 0), "#e8b27c");
        add(ball(0.135, 0, 0.03, 0, [1.05, 0.5, 1.05], 16), "#f7a8c0");
        add(ball(0.045, 0, 0.11, 0.02), "#e2604e");
      }),
      yam({ isCracked: false, hasPlaster: false }),
      can.glue(),
      rain.glue(),
    ]);
    return { stand, lemon, sushi, cake, small, pail, drops };
  },
  pose(stage, { stand, lemon, sushi, cake, small, pail, drops }, time) {
    lay(stand, [0, 0, -0.1]);
    for (const [i, fruit] of [lemon, sushi, cake].entries()) lay(fruit, [-0.32 + i * 0.52, 1.92, -0.12], { lean: Math.sin(time * 1.5 + i * 1.7) * 0.07 }, 1.12);
    lay(small, [0.55, 0.3, 0.1], { lean: 0.35, turn: 0.4 }, 0.42);
    const part = time % POURS.every;
    const pours = smoothstep(POURS.from, POURS.from + 0.4, part) * (1 - smoothstep(POURS.to, POURS.to + 0.4, part));
    const gardener: Person = { x: -0.46, z: 0.62, size: 1.25, turn: 1.1, tilt: pours * 0.08, looks: 0.25, nods: 0.05 + sway(time, 2) * 0.03, arms: [{ out: 0, fore: 0.9 + pours * 0.25 }, { out: 0, fore: 0.9 + pours * 0.25 }], color: COATS.whale };
    stage.person(gardener, "gardener");
    lay(pail, [-0.06, 0.62 + pours * 0.08, 0.5], { turn: 0.25, lean: -pours * 0.65 });
    drops.visible = pours > 0.9;
    lay(drops, [0.3, 0.52 - ((time * 1.6) % 0.09), 0.4]);
  },
});
