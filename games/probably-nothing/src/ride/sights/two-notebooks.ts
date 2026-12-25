import type * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { bigPencil, onPage, openNotebook, Written } from "./notebook.ts";
import { COATS, lay, PALE_WOOD, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { sway } from "./sight.ts";

/** Halls. In the first there is still one notebook. */
export const ONE_NOTEBOOK = 21;
export const TWO_NOTEBOOKS = 23;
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
/** The pencil at a line, from the second it starts till it is done, and over the page the rest of the time. */
function write(pencil: THREE.Object3D, line: Written, time: number, from: number, to: number): void {
  const point = line.show(clamp((time - from) / (to - from), 0, 1));
  const waits = 1 - smoothstep(from - 0.6, from, time) + smoothstep(to + 0.1, to + 0.8, time);
  const wiggle = waits > 0.02 ? 0 : Math.sin(time * 22) * 0.02;
  lay(pencil, [point.x + 0.06 * waits, point.y + (0.16 + sway(time, 2.6) * 0.05) * waits + wiggle, point.z + 0.02 + 0.14 * waits], { tilt: 0.45, lean: -0.55 + wiggle * 2 });
}
const written = new WeakMap<THREE.Object3D, Written>();
async function withLine(words: string) {
  const [pencil, line] = await Promise.all([bigPencil(), Written.load(words, 0.62, 1, 2.6, 165)]);
  written.set(line.mesh, line);
  return { pencil, line: line.mesh };
}

/** It is all in there: who paid whom, and who robbed the jar. */
export const oneNotebook = scene({
  still: 3,
  make: async () => ({ ...(await notebook(PAINT.blue)), pencil: await bigPencil() }),
  pose(_stage, { drawing, pencil }, time) {
    layRobbery(drawing);
    const over = onPage(0.5, 2.2, 0.14);
    lay(pencil, [over.x, over.y + sway(time, 2.6) * 0.06, over.z], { tilt: 0.45, lean: -0.55 + Math.sin(time * 1.3) * 0.08 });
  },
});

const RUBS = { from: 1, to: 2.8 };
const GOES_ON = { from: 3.5, to: 5 };
/** In this one the robbery is rubbed out, and the pencil goes on as if nothing had happened. */
export const rubbedOut = scene({
  still: GOES_ON.to + 1,
  make: async () => {
    const rubber = new Workbench("rubber for a robbery").add("gloss", put(board(0.3, 0.18, 0.16, 0.05), 0.08, 0.06, 0.08), "#f58fa8").add("paper", put(board(0.22, 0.2, 0.18, 0.02), 0.16, 0.08, 0.08), "#4f9fd0");
    return { ...(await notebook(PAINT.blue)), ...(await withLine("3. Give it back.")), rubber: await rubber.glue() };
  },
  pose(_stage, { drawing, rubber, pencil, line }, time) {
    const rubs = clamp((time - RUBS.from) / (RUBS.to - RUBS.from), 0, 1);
    layRobbery(drawing, 1 - smoothstep(0.35, 1, rubs));
    const isRubbing = rubs > 0 && rubs < 1;
    const away = 1 - smoothstep(RUBS.from - 0.5, RUBS.from, time) + smoothstep(RUBS.to, RUBS.to + 0.6, time);
    const at = onPage(DRAWN.x + (isRubbing ? Math.sin(time * 13) * 0.2 : 0), DRAWN.line + (isRubbing ? Math.sin(time * 5) * 0.4 : 0), 0.06 + away * 0.18);
    lay(rubber, [at.x + away * 0.2, at.y + away * 0.42 + sway(time, 3) * 0.03 * away, at.z], { lean: 0.35, turn: -0.1 }, 1.15);
    write(pencil, written.get(line)!, time, GOES_ON.from, GOES_ON.to);
  },
  sounds(audio, before, time) {
    const strokes = (at: number) => Math.floor(clamp(at - RUBS.from, 0, RUBS.to - RUBS.from) / 0.36);
    if (strokes(time) > strokes(before)) audio.squeak(0.7, 0.35);
  },
});

/** In this one nobody touches anything. Its gentleman sees to that, and his pencil goes on as well. */
export const leftAsItWas = scene({
  still: GOES_ON.to + 1,
  make: async () => {
    const bow = new Workbench("bow tie of a gentleman").add("felt", ball(0.03, 0, 0, 0.01, [1, 1, 0.8], 10), "#e2604e");
    for (const side of [-1, 1]) bow.add("felt", ball(0.055, side * 0.06, 0, 0, [1, 0.75, 0.5], 12), "#e2604e");
    const moustache = new Workbench("moustache of a gentleman");
    for (const side of [-1, 1]) moustache.add("felt", ball(0.055, side * 0.045, 0, 0, [1.15, 0.5, 0.5], 12).rotateZ(side * 0.25), "#f4f0ea");
    const [tie, hair] = await Promise.all([bow.glue(), moustache.glue()]);
    return { ...(await notebook(PAINT.green)), ...(await withLine("4. We go on.")), tie, hair };
  },
  pose(stage, { drawing, pencil, line, tie, hair }, time) {
    layRobbery(drawing);
    write(pencil, written.get(line)!, time, GOES_ON.from, GOES_ON.to);
    const shakes = Math.sin(time * 5) * 0.28 * smoothstep(1, 1.3, time % 4) * (1 - smoothstep(2.6, 2.9, time % 4));
    const gentleman: Person = { x: -0.55, z: 0.62, size: 1.12, turn: 0.1, looks: shakes, arms: [{ out: -0.75, fore: 1.25 }, { out: -0.75, fore: 1.4 }], color: COATS.green, wood: PALE_WOOD };
    stage.person(gentleman);
    stage.pin(tie, gentleman, [0, 0.46, 0.17]);
    stage.pin(hair, { ...gentleman, turn: gentleman.turn! + shakes }, [0, 0.62, 0.225]);
  },
});
