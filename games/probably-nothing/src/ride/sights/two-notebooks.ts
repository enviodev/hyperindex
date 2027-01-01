import type * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import { bigPencil, HOP, hopsTo, layPencil, onPage, openNotebook, rests, write, Written } from "./notebook.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";

/** Halls. In the first there is still one notebook. */
export const ONE_NOTEBOOK = 5;
export const TWO_NOTEBOOKS = 6;
/** Where on the right page the robbery is, and how large. */
const DRAWN = { x: 0.36, line: 0.75 };

/** What was written last: a purple hand in everybody's jar, drawn by somebody in a hurry. */
function robbery(): Promise<THREE.Group> {
  const ink = "#2b2f8a";
  const bench = new Workbench("drawing of the robbery");
  for (const side of [-1, 1]) bench.add("felt", put(board(0.018, 0.27, 0.008, 0.003), -0.12 + side * 0.12, 0, 0, { lean: side * 0.05 }), ink);
  bench.add("felt", put(board(0.26, 0.018, 0.008, 0.003), -0.12, -0.14, 0), ink);
  for (const [x, y] of [[-0.18, -0.09], [-0.1, -0.09], [-0.04, -0.09], [-0.15, -0.03], [-0.07, -0.03], [-0.11, 0.03], [0.11, 0.1]] as const) bench.add("gloss", put(turned(0.038, 0.038, 0.01, 14, 0.003), x, y, 0, { tilt: Math.PI / 2 }), "#f2a51c");
  bench.add("felt", ball(0.055, 0.12, 0.05, 0.004, [1.3, 0.8, 0.15], 14), "#8a5fc0").add("felt", put(board(0.15, 0.07, 0.01, 0.004), 0.23, 0.03, 0, { lean: -0.1 }), "#4a3a6a");
  return bench.glue();
}
async function notebook(cover: string) {
  const [book, drawing, one, two] = await Promise.all([openNotebook(cover), robbery(), Written.load("1. A paid B.", 0.62, -1, 0, 185), Written.load("2. C paid D.", 0.62, -1, 1.1, 185)]);
  for (const line of [one, two]) line.show(1);
  return { book, drawing, one: one.mesh, two: two.mesh };
}
function layRobbery(drawing: THREE.Object3D, size = 1): void {
  lay(drawing, onPage(DRAWN.x, DRAWN.line, 0.042).toArray(), { tilt: -0.16, turn: -0.1 }, size * 1.25);
}
const written = new WeakMap<THREE.Object3D, Written>();
async function withLine(words: string) {
  const [pencil, line] = await Promise.all([bigPencil(), Written.load(words, 0.62, 1, 2.6, 184)]);
  written.set(line.mesh, line);
  return { pencil, line: line.mesh };
}

const POINTS = { every: 6, first: [1.4, 2.6], then: [3, 4.2], goesOver: 0.4 } as const;
/** It is all in there: who paid whom, and who robbed the jar. Now and then the pencil gets up and points at the one, and then at the other. */
export const oneNotebook = scene({
  still: 0,
  make: async () => ({ ...(await notebook(PAINT.blue)), pencil: await bigPencil() }),
  pose(stage, { drawing, pencil }, time) {
    layRobbery(drawing);
    const { every, first, then, goesOver } = POINTS;
    const { part } = stage.lap(time, every);
    const isUp = smoothstep(first[0] - HOP.seconds, first[0], part) * (1 - smoothstep(then[1], then[1] + HOP.seconds, part));
    const taps = part > first[0] && part < then[1] ? Math.abs(Math.sin(part * 7)) * 0.03 : 0;
    const at = hopsTo(onPage(-0.4, 0.62, 0.045), onPage(DRAWN.x - 0.06, 1.8, 0.045), smoothstep(first[1], first[1] + goesOver, part));
    layPencil(pencil, at.setY(at.y - taps), isUp);
  },
});

const RUBS = { from: 1, to: 2.8 };
const GOES_ON = { from: 3.5, to: 5 };
const RUBBER_LIES = rests(-0.55, 0.03);
/** In this one the robbery is rubbed out, and the pencil goes on as if nothing had happened. */
export const rubbedOut = scene({
  still: GOES_ON.to + 1,
  make: async () => {
    const rubber = new Workbench("rubber for a robbery").add("gloss", put(board(0.3, 0.18, 0.16, 0.05), 0.08, 0.06, 0.08), "#f58fa8").add("paper", put(board(0.22, 0.2, 0.18, 0.02), 0.16, 0.08, 0.08), "#4f9fd0");
    // Where the robbery was there is room for larger letters, which a phone needs.
    const lines = await Promise.all([Written.load("3. Give it", 0.63, 1, 2, 270, 0.27), Written.load("back.", 0.35, 1, 3.3, 270, 0.27)]);
    for (const line of lines) written.set(line.mesh, line);
    return { ...(await notebook(PAINT.blue)), pencil: await bigPencil(), line: lines[0].mesh, end: lines[1].mesh, rubber: await rubber.glue() };
  },
  pose(_stage, { drawing, rubber, pencil, line, end }, time) {
    const rubs = clamp((time - RUBS.from) / (RUBS.to - RUBS.from), 0, 1);
    layRobbery(drawing, 1 - smoothstep(0.35, 1, rubs));
    const isUp = smoothstep(RUBS.from - HOP.seconds, RUBS.from, time) * (1 - smoothstep(RUBS.to, RUBS.to + HOP.seconds, time));
    const at = hopsTo(RUBBER_LIES, onPage(DRAWN.x + Math.sin((time - RUBS.from) * 13) * 0.2, DRAWN.line + Math.sin((time - RUBS.from) * 5) * 0.4, 0.06), isUp);
    lay(rubber, at.toArray(), { lean: 0.35 * isUp, turn: -0.1 * isUp, tilt: -0.16 * isUp });
    write(pencil, [written.get(line)!, written.get(end)!], time, GOES_ON);
  },
  sounds(audio, before, time) {
    const strokes = (at: number) => Math.floor(clamp(at - RUBS.from, 0, RUBS.to - RUBS.from) / 0.36);
    if (strokes(time) > strokes(before)) audio.squeak(0.7, 0.35);
  },
});

/** In this one nobody touches anything, and the pencil goes on as well. Between the two stands somebody who looks as long at the one as at the other. */
export const leftAsItWas = scene({
  still: GOES_ON.to + 1,
  make: async () => ({ ...(await notebook(PAINT.blue)), ...(await withLine("4. We go on.")) }),
  pose(stage, { drawing, pencil, line }, time) {
    layRobbery(drawing);
    write(pencil, written.get(line)!, time, GOES_ON);
    stage.person({ x: -0.58, z: 0.62, size: 0.96, turn: 0.1, looks: looksFromSideToSide(stage.lap(time, 6).part), nods: -0.1, arms: [{ out: 0.15 }, { out: 0.15 }], color: DUCKS.bear });
  },
});
/** Three seconds at each. */
const looksFromSideToSide = (part: number) => 0.85 * (smoothstep(0, 0.6, part) - smoothstep(3, 3.6, part)) * 2 - 0.85;
