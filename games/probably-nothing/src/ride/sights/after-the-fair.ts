import * as THREE from "three";
import { Random, smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { plain, put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { counter, HATCH, shutter } from "./counter.ts";
import { COATS, HONEY_WOOD, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const LEAVES = 44;
const STROKE = 1.7;
/** The stall is shut, the leaves have come down on last year's coins, and somebody sweeps. */
export const afterTheFair = scene({
  still: 0.75,
  looksAt: 0.9,
  make: async () => {
    const random = new Random("leaves after the fair");
    const heap = new Workbench("autumn leaves").add("felt", ball(0.52, 0, -0.05, 0, [1.25, 0.5, 0.85], 16), "#d9803c");
    const leaf = (x: number, y: number, z: number, flat: number) => heap.add("felt", put(plain(new THREE.SphereGeometry(0.085, 6, 3).scale(1.35, 0.16, 0.8)), 0, 0, 0, { tilt: random.range(-flat, flat), lean: random.range(-flat, flat), turn: random.range(0, 6) }).translate(x, y, z), random.pick(["#e2604e", "#f2a33c", "#ffc83d", "#c9713a"]));
    for (let i = 0; i < LEAVES; i++) {
      const [turn, out] = [i * 2.4, Math.sqrt(i / LEAVES)];
      leaf(Math.sin(turn) * out * 0.68, 0.24 * (1 - out ** 2) + 0.02, Math.cos(turn) * out * 0.46, 0.5);
    }
    for (let i = 0; i < 14; i++) leaf(random.range(-0.9, 0.9), 0.02, random.range(-0.25, 0.9), 0.1);
    const brush = new Workbench("broom for a fair").add("wood", put(turned(0.024, 0.024, 1.2, 10, 0.008), 0, 0.75, 0)).add("felt", put(turned(0.06, 0.13, 0.26, 14, 0.02), 0, 0.13, 0), "#ffc83d");
    brush.add("felt", put(turned(0.066, 0.075, 0.05, 14, 0.012), 0, 0.24, 0), "#e2604e");
    const [stall, shut, leaves, broom, dog, noodle, yam] = await Promise.all([counter({ wall: "#f3b7c6", trim: "#e2604e" }), shutter("#f0909c"), heap.glue(), brush.glue(), coin("dog", 0.25), coin("noodle", 0.21), coin("yam", 0.18)]);
    shut.position.set(0, HATCH.hole.bottom + HATCH.hole.high, 0.2);
    stall.add(shut);
    // Three of them look out of the leaves.
    leaves.add(dog, noodle, yam);
    dog.position.set(-0.22, 0.26, 0.2);
    dog.rotation.set(-0.35, 0.1, 0.25);
    noodle.position.set(0.3, 0.2, 0.27);
    noodle.rotation.set(-0.5, -0.1, -0.3);
    yam.position.set(0.02, 0.36, -0.12);
    yam.rotation.set(-0.3, 0, -0.1);
    return { stall, leaves, broom };
  },
  pose: (stage, { stall, leaves, broom }, time) => {
    const { side } = stage;
    lay(stall, [side * 0.1, 0, -0.75]);
    const part = (time % STROKE) / STROKE;
    const sweeps = smoothstep(0.1, 0.45, part) - smoothstep(0.6, 1, part);
    lay(leaves, [-side * (0.3 + sweeps * 0.05), 0, 0.32]);
    leaves.scale.x = 1 - sweeps * 0.05;
    const sweeper: Person = { x: side * 0.68, z: 0.32, size: 1.35, turn: -side * (0.75 + sweeps * 0.18), tilt: 0.05 + sweeps * 0.05, nods: 0.22, color: COATS.green, wood: HONEY_WOOD, arms: [{ fore: 1.0, out: -0.15 }, { fore: 0.75, out: -0.15 }] };
    stage.person(sweeper);
    lay(broom, [side * (0.42 - sweeps * 0.2), 0.02, 0.62], { lean: -side * (0.3 - sweeps * 0.42), tilt: -0.12 });
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, STROKE * 0.2, STROKE)) audio.tock(0, 0.25);
  },
});
