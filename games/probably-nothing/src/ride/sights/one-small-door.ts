import { board, PAINT, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { COATS, HONEY_WOOD, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { sway } from "./sight.ts";

const HUNG = [["#4a82bd", -0.72], ["#e2604e", -0.5], ["#8fd0bd", 0.62], ["#a58ad0", 0.84]] as const;
const LEFT = ["#e2604e", "#46538f", "#ffc62e", "#5fa364", "#f0909c", "#6fb4ee"] as const;
/** A narrow door. Those who were in a hurry left their coats and their shoes. He waits, with his bag packed. */
export const oneSmallDoor = scene({
  still: 1,
  pace: 0.4,
  make: async () => {
    const wall = new Workbench("wall with a small door").add("felt", put(board(2, 2.1, 0.1, 0.04), 0.04, 1.05, 0), "#93a9c9").add("gloss", put(board(2.04, 0.12, 0.14, 0.03), 0.04, 0.06, 0), "#fff6e8");
    // Ajar, and what is behind it is lighter than in here.
    wall.add("felt", put(board(0.46, 1.42, 0.03, 0.01), 0.04, 0.72, 0.05), "#ffe9b0").add("gloss", put(board(0.44, 1.4, 0.05, 0.02), 0.22, 0, 0).rotateY(-1.05).translate(-0.18, 0.72, 0.09), "#c98d5c");
    for (const x of [-0.24, 0.32]) wall.add("gloss", put(board(0.08, 1.52, 0.1, 0.02), x, 0.76, 0.06), "#fff6e8");
    wall.add("gloss", put(board(0.64, 0.09, 0.1, 0.02), 0.04, 1.5, 0.06), "#fff6e8");
    for (const [color, x] of HUNG) {
      wall.add("wood", put(turned(0.022, 0.022, 0.12, 10, 0.008), x, 1.62, 0.1, { tilt: Math.PI / 2 }));
      wall.add("felt", put(turned(0.05, 0.17, 0.72, 16, 0.03).scale(1, 1, 0.45), x, 1.26, 0.11), color).add("felt", ball(0.055, x, 1.6, 0.11, [1.3, 0.7, 0.7], 10), color);
      for (const side of [-1, 1]) wall.add("felt", put(turned(0.035, 0.05, 0.46, 10, 0.02), x + side * 0.12, 1.32, 0.12, { lean: side * 0.16 }), color);
    }
    const shoes = new Workbench("shoes that were left");
    for (const [i, color] of LEFT.entries()) for (const foot of [-1, 1]) {
      const [x, z, turn] = [-0.3 + (i % 3) * 0.46 + (i > 2 ? 0.1 : 0), 0.42 + Math.floor(i / 3) * 0.42, Math.PI + Math.sin(i * 5 + foot * 0.4) * 0.6];
      const shoe = (geometry: ReturnType<typeof ball>) => geometry.translate(foot * 0.085, 0, 0).rotateY(turn).translate(x, 0, z);
      shoes.add("gloss", shoe(ball(0.09, 0, 0.045, 0.05, [0.75, 0.6, 1.35], 14)), color).add("felt", shoe(ball(0.06, 0, 0.095, -0.03, [0.85, 0.5, 0.9], 10)), "#4a3a6a").add("felt", shoe(put(board(0.12, 0.03, 0.25, 0.012), 0, 0.015, 0.04)), PAINT.cream);
    }
    const bag = new Workbench("a packed bag").add("felt", put(board(0.34, 0.27, 0.15, 0.05), 0, 0.14, 0), "#c98d5c").add("gloss", put(board(0.13, 0.04, 0.05, 0.015), 0, 0.3, 0), "#8a5636");
    const [front, left, packed] = await Promise.all([wall.glue(), shoes.glue(), bag.glue()]);
    return { front, left, packed };
  },
  pose(stage, { front, left, packed }, time) {
    lay(front, [0, 0, -0.6]);
    lay(left, [0.06, 0, -0.4], {}, 1.15);
    const waits: Person = { x: -0.72, z: 0.55, size: 1.25, turn: 2.2, y: sway(time, 3.8) * 0.01, looks: 0.45 * Math.sin(time * 0.8), nods: 0.12, arms: [{ out: 0.02 }, { out: 0.02 }], color: COATS.teal, wood: HONEY_WOOD };
    stage.person(waits);
    lay(packed, [-0.62, 0, 1.05], { turn: 0.3 }, 1.2);
  },
});
