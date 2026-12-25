import { clamp, smoothstep } from "../../engine/math.ts";
import { cord, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { glowing, shine } from "./glow.ts";
import { bigPencil, onPage, openNotebook, Written } from "./notebook.ts";
import { lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { sway } from "./sight.ts";
import * as THREE from "three";

const WRITES = { from: 1.4, to: 4.4 };

/** A new exercise book for everybody. A pencil writes its first line, and waits for the next. */
export const firstLine = scene({
  still: WRITES.to + 1,
  make: async () => {
    const lamp = new Workbench("reading lamp").add("wood", put(turned(0.2, 0.22, 0.05, 24, 0.02), 0.95, 0.025, -0.2)).add("wood", cord([[0.95, 0.05, -0.2], [0.98, 1.3, -0.25], [0.75, 1.95, 0], [0.42, 1.98, 0.3]], 0.03, 24)).add("gloss", put(turned(0.07, 0.22, 0.2, 22, 0.015), 0.38, 1.93, 0.34, { tilt: 0.25, lean: 0.25 }), "#ffc62e");
    const [book, pencil, stand, line] = await Promise.all([openNotebook(), bigPencil(), lamp.glue(), Written.load("1. Somebody paid somebody.", 0.62, -1, 0)]);
    lines.set(line.mesh, line);
    return { book, pencil, stand, line: line.mesh, bulb: glowing(ball(0.1, 0.36, 1.84, 0.37), "#ffe7a8") };
  },
  pose(_stage, { book, pencil, line, bulb }, time) {
    lay(book, [0, 0, 0]);
    shine(bulb, 1.6);
    const writes = clamp((time - WRITES.from) / (WRITES.to - WRITES.from), 0, 1);
    const point = lines.get(line)!.show(writes);
    // Before it begins, and once it is done, it waits over the page.
    const waits = 1 - smoothstep(WRITES.from - 0.6, WRITES.from, time) + smoothstep(WRITES.to + 0.1, WRITES.to + 0.8, time);
    const rests = onPage(0.36, 2, 0.16);
    const wiggle = Math.sin(time * 22) * 0.02 * (waits > 0.02 ? 0 : 1);
    lay(pencil, [point.x + (rests.x - point.x) * waits * (writes < 1 ? 0.4 : 1), point.y + (rests.y - point.y) * waits + wiggle + sway(time, 2.6) * 0.05 * waits, point.z + 0.02 + waits * 0.14], { tilt: 0.45, lean: -0.55 + waits * 0.15 + wiggle * 2 });
  },
  sounds(audio, before, time) {
    if (time > WRITES.from && time < WRITES.to && Math.floor(time / 0.28) > Math.floor(before / 0.28)) audio.tock(3);
  },
});
/** What a line knows about itself besides its mesh. */
const lines = new WeakMap<THREE.Object3D, Written>();
void plain;
