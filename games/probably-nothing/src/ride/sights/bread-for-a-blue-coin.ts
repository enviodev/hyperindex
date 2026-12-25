import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { counter, HATCH } from "./counter.ts";
import { BROWN_WOOD, COATS, HONEY_WOOD, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";

const CAR = 5;
const SHELF = HATCH.hole.bottom + 0.01;
/** She has paid with a digital dollar, and what the baker and she find interesting is something outside. */
export const breadForABlueCoin = scene({
  still: 1,
  looksAt: 1.25,
  make: async () => {
    const bread = new Workbench("bread on a counter");
    for (const [x, y, z, turn] of [[0, 0.09, 0, 0.2], [0.07, 0.25, -0.02, -0.25]] as const) {
      bread.add("felt", ball(0.13, 0, 0, 0, [1.75, 0.78, 1], 16).rotateY(turn).translate(x, y, z), "#d9934a");
      for (const cut of [-0.11, 0, 0.11]) bread.add("felt", ball(0.05, cut, 0.085, 0.01, [0.42, 0.5, 1.5], 8).rotateY(turn).translate(x, y, z), "#ffe2a8");
    }
    const hat = new Workbench("hat of a baker").add("felt", put(turned(0.19, 0.18, 0.14, 24, 0.02), 0, 0.42, 0), "#ffffff");
    for (let i = 0; i < 5; i++) hat.add("felt", ball(0.13, Math.sin(i * 1.257) * 0.12, 0.55, Math.cos(i * 1.257) * 0.12), "#ffffff");
    hat.add("felt", ball(0.15, 0, 0.6, 0), "#ffffff");
    const loaf = new Workbench("loaf under an arm").add("felt", ball(0.1, 0, 0, 0, [0.95, 0.8, 3.1], 16), "#d9934a");
    for (const z of [-0.16, 0, 0.16]) loaf.add("felt", ball(0.045, 0, 0.065, z, [1.4, 0.4, 0.5], 8), "#ffe2a8");
    const [shop, loaves, white, stick, blue] = await Promise.all([counter({ wall: "#ffe0b0", trim: "#e2853f", sign: "BREAD" }), bread.glue(), hat.glue(), loaf.glue(), coin("dollar", 0.17)]);
    return { shop, loaves, white, stick, blue };
  },
  pose: (stage, { shop, loaves, white, stick, blue }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    lay(loaves, [side * 0.34, SHELF, -0.4]);
    lay(blue, [-side * 0.12, SHELF + 0.17, -0.24], { tilt: -0.12, turn: -side * 0.1 });
    // Both heads follow the same thing, which goes past out here, behind whoever rides by.
    const part = time % CAR;
    const goes = smoothstep(0.4, 2.6, part) - smoothstep(3.4, 4.8, part);
    const looks = -side * (0.75 - goes * 0.6);
    const baker: Person = { x: side * 0.02, y: 0.72, z: -0.52, size: 1.0, turn: -side * 0.1, looks, nods: -0.08, color: COATS.cream, wood: BROWN_WOOD, arms: [{ fore: 0.95, out: 0.1 }, { fore: 0.95, out: 0.1 }] };
    const buyer: Person = { x: side * 0.7, z: 0.34, size: 1.35, turn: -side * 0.75, looks: looks + side * 0.65, nods: -0.08, color: COATS.green, wood: HONEY_WOOD, arms: side > 0 ? [{ out: 0.1 }, { fore: 0.7, out: 0.35 }] : [{ fore: 0.7, out: 0.35 }, { out: 0.1 }] };
    for (const person of [baker, buyer]) stage.person(person);
    stage.pin(white, baker, [0, 0.52, 0], { turn: looks });
    stage.pin(stick, buyer, [side * 0.27, 0.34, 0.12], { tilt: -0.35 });
  },
});
