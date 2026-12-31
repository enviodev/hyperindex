import type * as THREE from "three";
import { cord, put, turned, Workbench } from "../../world/workshop.ts";
import { glowing, shine } from "./glow.ts";
import { bigPencil, openNotebook, write, Written } from "./notebook.ts";
import { lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";

const WRITES = { from: 1.4, to: 4.4 };

/** A new exercise book for everybody. A pencil writes its first line, and waits for the next. */
export const firstLine = scene({
  still: WRITES.to + 1,
  make: async () => {
    const lamp = new Workbench("reading lamp").add("wood", put(turned(0.2, 0.22, 0.05, 24, 0.02), 0.45, 0.025, -0.7)).add("wood", cord([[0.45, 0.05, -0.7], [0.5, 1.3, -0.72], [0.52, 1.98, -0.3], [0.42, 1.98, 0.3]], 0.03, 24)).add("gloss", put(turned(0.07, 0.22, 0.2, 22, 0.015), 0.38, 1.93, 0.34, { tilt: 0.25, lean: 0.25 }), "#ffc62e");
    const [book, pencil, stand, line] = await Promise.all([openNotebook(), bigPencil(), lamp.glue(), Written.load("1. A paid B.", 0.62, -1, 0, 185)]);
    lines.set(line.mesh, line);
    return { book, pencil, stand, line: line.mesh, bulb: glowing(ball(0.1, 0.36, 1.84, 0.37), "#ffe7a8") };
  },
  pose(_stage, { book, pencil, line, bulb }, time) {
    lay(book, [0, 0, 0]);
    shine(bulb, 1.6);
    write(pencil, lines.get(line)!, time, WRITES);
  },
  sounds(audio, before, time) {
    if (time > WRITES.from && time < WRITES.to && Math.floor(time / 0.28) > Math.floor(before / 0.28)) audio.tock(3);
  },
});
/** What a line knows about itself besides its mesh. */
const lines = new WeakMap<THREE.Object3D, Written>();
