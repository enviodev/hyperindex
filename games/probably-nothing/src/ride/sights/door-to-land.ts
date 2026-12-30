import { clamp, smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { glowing, shine } from "./glow.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";
import * as THREE from "three";

const PUSHES = { every: 1.15 };
const PURSE = { high: 0.3 };
/** Fuller than it can be shut. */
function purse(): Promise<THREE.Group> {
  const bench = new Workbench("fat purse").add("felt", put(board(0.46, PURSE.high, 0.2, 0.08), 0, 0, 0), "#3f9f9a").add("gloss", cutTorus(0.16, 0.028, Math.PI).translate(0, 0.1, 0), "#ffc83d");
  for (const [x, lean] of [[-0.13, 0.3], [0, -0.1], [0.13, -0.4]] as const) bench.add("gloss", put(turned(0.095, 0.095, 0.03, 18, 0.008), x, 0.24, 0, { tilt: Math.PI / 2, lean }), "#ffc83d");
  return bench.glue();
}
/** The top of a head, for somebody a metre tall. */
const ON_THE_HEAD = 1.01;
/** It opens this very minute. Three want to be first, and each has a purse on their head. */
export const doorToLand = scene({
  still: 1.2,
  looksAt: 1.1,
  make: async () => {
    const bench = new Workbench("door to land");
    for (const side of [-1, 1]) bench.add("gloss", put(board(0.18, 1.86, 0.24, 0.04), side * 0.8, 0.93, 0), "#fff6e8");
    bench.add("gloss", put(board(1.9, 0.14, 0.28, 0.04), 0, 1.86, 0), "#fff6e8").add("plush", put(board(1.42, 0.05, 0.9, 0.02), 0, 0.03, -0.4), "#7cc46e");
    const leaf = (side: -1 | 1) => new Workbench(`leaf ${side}`).add("gloss", put(board(0.7, 1.74, 0.07, 0.025), -side * 0.35, 0.9, 0), "#5fa364").add("gloss", put(board(0.48, 0.56, 0.03, 0.02), -side * 0.35, 1.32, 0.035), "#7cc46e").add("gloss", put(board(0.48, 0.56, 0.03, 0.02), -side * 0.35, 0.56, 0.035), "#7cc46e").add("gloss", ball(0.05, -side * 0.62, 0.9, 0.07), "#ffc83d").glue();
    const sign = new Label([{ text: "LAND", size: 300 }], 1.2, 0.4, { background: "#fff6df", ink: "#3d7a45", border: "#5fa364" }, 0.3).mesh;
    const [door, left, right, first, second, third] = await Promise.all([bench.glue(), leaf(-1), leaf(1), purse(), purse(), purse()]);
    return { door, left, right, first, second, third, sign, day: glowing(new THREE.PlaneGeometry(1.44, 1.78).translate(0, 0.9, -0.82), "#bfeaa8") };
  },
  pose(stage, { door, left, right, first, second, third, sign, day }, time) {
    const z = -0.7;
    for (const part of [door, day]) lay(part, [0, 0, z]);
    shine(day, 0.75);
    lay(sign, [0, 2.12, z + 0.1]);
    const opens = smoothstep(0.2, 0.55, time) * (1 + Math.sin(time * 9) * 0.04);
    lay(left, [-0.7, 0, z + 0.05], { turn: opens * 1.45 });
    lay(right, [0.7, 0, z + 0.05], { turn: -opens * 1.45 });
    const beat = (time / PUSHES.every) * Math.PI * 2;
    // Nobody gets further than the others.
    for (const [bag, x, color, phase] of [[first, -0.35, DUCKS.bull, 0], [second, 0, DUCKS.dog, 2.1], [third, 0.35, DUCKS.whale, 4.2]] as const) {
      const push = Math.sin(beat + phase);
      const pusher: Person = { x: x + Math.sin(beat * 0.5 + phase) * 0.02, y: Math.max(0, push) * 0.07, z: (x === 0 ? 0.82 : 0) - push * 0.07, size: 0.92, turn: Math.PI + Math.sin(beat + phase) * 0.1, tilt: 0.14 + push * 0.06, lean: Math.sin(beat * 0.5 + phase) * 0.06, looks: phase === 0 ? 0.9 * clamp(push, 0, 1) : phase > 4 ? -0.9 * clamp(push, 0, 1) : 0, arms: [{ out: 0.7, fore: 1.6 }, { out: 0.7, fore: 1.6 }], color };
      stage.person(pusher);
      stage.pin(bag, pusher, [0, ON_THE_HEAD + PURSE.high / 2, 0], { lean: push * 0.08 });
    }
  },
  sounds(audio, before, time) {
    if (before < 0.3 && time >= 0.3) audio.creak(0.6);
    if (comesRound(before, time, 0.8, PUSHES.every)) audio.squeak();
  },
});
