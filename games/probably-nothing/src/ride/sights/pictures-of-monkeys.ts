import type * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, cutOut, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { passes } from "./laps.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";

const PICTURE = { wide: 0.68, high: 0.74 };
/** Whoever is in it looks out of a frame, their middle at the origin. */
function framed(name: string, frame: string, sky: string, draws: (bench: Workbench) => void): Promise<THREE.Group> {
  const { wide, high } = PICTURE;
  const bench = new Workbench(name).add("felt", put(board(wide - 0.06, high - 0.06, 0.03, 0.01), 0, 0, 0), sky);
  const shape = roundedShape(wide, high, 0.05);
  shape.holes.push(roundedShape(wide - 0.16, high - 0.16, 0.03) as THREE.Path);
  bench.add("gloss", cutOut(shape, 0.07, 0.02).translate(0, 0, 0), frame);
  draws(bench);
  return bench.glue();
}
/** No ape that anybody owns: brown, with round ears, and that is all. */
const monkey = (sky: string, fur: string) => framed(`monkey ${sky}`, "#ffc83d", sky, (bench) => {
  bench.add("felt", ball(0.2, 0, 0.03, 0.05, [1, 1, 0.3], 22), fur);
  for (const side of [-1, 1]) bench.add("felt", ball(0.085, side * 0.21, 0.05, 0.03, [1, 1.1, 0.35], 14), fur).add("felt", ball(0.05, side * 0.215, 0.05, 0.055, [1, 1.1, 0.3], 12), "#f2c9a0").add("felt", ball(0.095, side * 0.065, 0.075, 0.08, [1, 1.05, 0.3], 14), "#f2c9a0").add("gloss", ball(0.03, side * 0.065, 0.07, 0.112, [1, 1.2, 0.4], 10), "#3a2430");
  bench.add("felt", ball(0.14, 0, -0.07, 0.08, [1.15, 0.75, 0.4], 18), "#f2c9a0").add("gloss", cutTorus(0.07, 0.013, Math.PI).rotateZ(Math.PI).translate(0, -0.06, 0.137), "#3a2430").add("felt", ball(0.2, 0, -0.3, 0.02, [1.1, 0.5, 0.25], 16), fur);
});
/** A duck, as they were before the monkeys. */
const portrait = (color: THREE.Color) => framed("a portrait", "#a86f45", "#cfe8f4", (bench) => {
  const paint = `#${color.getHexString()}`;
  bench.add("gloss", ball(0.24, 0, -0.27, 0.02, [1, 0.75, 0.25], 18), paint).add("gloss", ball(0.17, 0, 0.03, 0.03, [1.04, 0.98, 0.45], 22), paint).add("gloss", ball(0.085, 0, -0.01, 0.11, [1.1, 0.42, 0.55], 16), "#ff8f2b");
  for (const side of [-1, 1]) bench.add("gloss", ball(0.026, side * 0.07, 0.075, 0.098, [1, 1.25, 0.4], 12), "#241a22");
});

const HANGS = { every: 5.2, up: 0.4, on: 1.3, waves: 1.9, off: 4.5 };
const WALL = { y: 1.52, z: -0.42 };
/** Now and then it hangs on its head, and is turned round on its nail. */
const TURNED = { from: 0.5, over: 1.1, sees: 1.35, right: 1.85 };
/** Somebody hangs a monkey over their own face. The neighbour has one already, and waves as if nothing had happened. */
export const monkeysOnTheWall = scene({
  still: 2.6,
  looksAt: 1.1,
  make: async () => {
    const wall = new Workbench("a wall for two pictures").add("felt", put(board(1.75, 2.15, 0.09, 0.04), 0, 1.075, -0.5), "#8fd0bd").add("gloss", put(board(1.8, 0.12, 0.13, 0.03), 0, 0.06, -0.5), "#fff6e8");
    for (const x of [-0.42, 0.42]) wall.add("gloss", put(turned(0.02, 0.02, 0.08, 10, 0.005), x, 1.86, -0.42, { tilt: Math.PI / 2 }), "#4a3a6a");
    const [back, portrayed, monkeyed, neighbours] = await Promise.all([wall.glue(), portrait(DUCKS.bull), monkey("#f7a8c0", "#a8683f"), monkey("#8ec8f0", "#8a6a9a")]);
    return { back, portrayed, monkeyed, neighbours };
  },
  pose(stage, { back, portrayed, monkeyed, neighbours }, time) {
    const { part, isFumble } = stage.lap(time, HANGS.every);
    const up = smoothstep(HANGS.up, HANGS.on, part) * (1 - smoothstep(HANGS.off, HANGS.every, part));
    const wrong = isFumble ? smoothstep(TURNED.from, TURNED.over, part) - smoothstep(TURNED.sees, TURNED.right, part) : 0;
    const waves = smoothstep(HANGS.waves, HANGS.waves + 0.3, part) * (1 - smoothstep(HANGS.off - 0.4, HANGS.off, part));
    lay(back, [0, 0, 0]);
    lay(portrayed, [-0.42, WALL.y, WALL.z]);
    lay(neighbours, [0.42, WALL.y, WALL.z], { lean: -0.04 });
    // From a chest to over a head, and on the nail.
    lay(monkeyed, [-0.42, 0.72 + up * (WALL.y - 0.72), 0.68 + smoothstep(0, 0.5, up) * 0.18 - smoothstep(0.7, 1, up) * (0.86 - WALL.z - 0.09)], { tilt: 0.2 * (1 - up), lean: wrong * Math.PI });
    const wave = 2.3 + Math.sin(time * 8) * 0.28;
    const holds = 1 - waves;
    const isHeld = 1 - smoothstep(0, 0.35, up);
    // Its arms are short, so it jumps for the nail.
    const jumps = Math.sin(clamp((up - 0.35) / 0.65, 0, 1) * Math.PI) * 0.16;
    const wing = (side: -1 | 1, out: number) => stage.reach(monkeyed, [side * 0.27, -PICTURE.high / 2 + 0.03, -0.02], isHeld, { out, fore: (0.9 + up * 1.7) * holds });
    const hanger: Person = { x: -0.44, y: jumps, z: 0.28, size: 1.02, turn: 0.25 * waves, looks: 0.7 * waves, arms: [wing(-1, 0.3), wing(1, 0.3 + waves * (wave - 0.3))], color: DUCKS.bull };
    stage.person(hanger);
    stage.person({ x: 0.46, z: 0.28, size: 1.02, turn: -0.25, looks: -0.6, arms: [{ out: 0.2 + waves * (wave - 0.2) }, { out: 0.2 }], color: DUCKS.whale });
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, HANGS.on, { every: HANGS.every, seed })) audio.tock(2);
  },
});
