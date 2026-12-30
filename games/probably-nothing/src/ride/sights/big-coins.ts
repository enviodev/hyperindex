import * as THREE from "three";
import { FONTS } from "../../engine/text.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, Label, put, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { type At, DUCKS, lay, scene } from "./scene.ts";
import { cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const RACK = { wide: 1.72, shelf: 0.72, high: 1.62 };
const RADIUS = 0.34;
const EVERY = 5;
function nameTag(name: string): THREE.Group {
  const { mesh } = new Label([{ text: name, size: 130, font: FONTS.hand, weight: 400 }], 0.4, 0.2, { background: "#fff6df", ink: "#4a3a6a", border: "#e2604e" }, 0.25);
  mesh.position.y = -0.17;
  const string = new THREE.Group();
  return string.add(mesh);
}
/** Each leaves a coin as large as a head, and a tag that says whose it is. */
export const bigCoins = scene({
  still: 3,
  looksAt: 1.2,
  make: async () => {
    const { wide, shelf, high } = RACK;
    const wood = "#7d8fc4";
    const bench = new Workbench("rack for big coins").add("gloss", put(board(wide, 0.09, 0.42, 0.03), 0, shelf, 0), wood).add("gloss", put(board(wide + 0.1, 0.11, 0.46, 0.04), 0, high, 0), wood).add("gloss", put(board(wide - 0.06, high - 0.1, 0.05, 0.02), 0, high / 2 + 0.05, -0.18), "#c8d0ee");
    for (const x of [-1, 0, 1]) bench.add("gloss", put(board(0.09, high, 0.42, 0.03), (x * wide) / 2, high / 2, 0), wood);
    for (const x of [-1, 1]) bench.add("gloss", cutTorus(0.035, 0.014, Math.PI * 1.4).translate((x * wide) / 4, high - 0.08, 0.25), "#ffc83d");
    const [rack, left, right] = await Promise.all([bench.glue(), coin("plain", RADIUS), coin("plain", RADIUS)]);
    return { rack, left, right, mia: nameTag("MIA"), ben: nameTag("BEN") };
  },
  pose: (stage, { rack, left, right, mia, ben }, time) => {
    const { side } = stage;
    lay(rack, [0, 0, -0.5]);
    const part = time % EVERY;
    const again = smoothstep(EVERY - 0.4, EVERY - 0.05, part);
    const [at, high] = [RACK.wide / 4, RACK.shelf + 0.05 + RADIUS];
    // The one further from the line has done it already, and keeps watch.
    lay(right, [side * at, high, -0.44]);
    lay(ben, [side * at, RACK.high - 0.05, -0.2], { lean: Math.sin(time * 1.6) * 0.04 });
    const puts = smoothstep(0.7, 1.6, part);
    const hangs = smoothstep(2, 2.6, part);
    // Against a chest, and away from it before that turns.
    const held: At = [-side * 0.34, 0.86, 0.94 + smoothstep(0, 0.03, puts) * 0.08];
    lay(left, [held[0] + (-side * at - held[0]) * puts + side * Math.sin(puts * Math.PI) * 0.62, held[1] + (high - held[1]) * puts + Math.sin(puts * Math.PI) * 0.1, held[2] + (-0.44 - held[2]) * puts], { turn: (1 - puts) * -side * 0.2 }, 1 - again);
    const giver: Person = { x: -side * 0.4, z: 0.42 - puts * 0.08, size: 1.1, turn: side * (0.15 + puts * 2.6 - hangs * 0.1) * (1 - again), tilt: puts * (1 - hangs) * 0.05, stretch: Math.sin(hangs * Math.PI) * 0.07, color: DUCKS.hodler, arms: [{ fore: 1.25 + Math.sin(hangs * Math.PI) * 1.1, out: -0.1 }, { fore: 1.25 + Math.sin(hangs * Math.PI) * 1.1, out: -0.1 }] };
    const guard: Person = { x: side * 0.68, z: 0.4, size: 1.25, turn: -side * 0.55, looks: -side * 0.35, nods: 0.04 + Math.sin(smoothstep(2.6, 3.4, part) * Math.PI * 2) ** 2 * 0.2, color: DUCKS.bull, arms: [{ out: 0.12 }, { out: 0.12 }] };
    stage.person(giver);
    stage.person(guard);
    lay(mia, [-side * at, RACK.high - 0.05, -0.2], { lean: Math.sin(time * 1.6) * 0.04 + (1 - hangs) * 0.5 }, hangs * (1 - again));
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1.6, EVERY)) audio.plate();
  },
});
