import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, put, turned, Workbench } from "../../world/workshop.ts";
import { type At, COATS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const EVERY = 6;
const MOVES = { takes: 0.5, puts: 1.7, turns: 2.3, waters: 2.9, done: 5.2 };
const between = (from: At, to: At, share: number, hop: number): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
/** Papers out of the good old cupboard go into a box of cardboard like everybody's. Whoever sorts them has moved in, with a plant. */
export const seriousPapers = scene({
  still: 1.1,
  looksAt: 1,
  make: async () => {
    const old = new Workbench("cupboard of a bank");
    old.add("wood", put(board(0.78, 1.75, 0.08, 0.02), 0, 0.9, -0.22)).add("wood", put(board(0.92, 0.12, 0.6, 0.04), 0, 1.8, 0)).add("wood", put(board(0.86, 0.12, 0.54, 0.03), 0, 0.06, 0));
    for (const side of [-1, 1]) old.add("wood", put(board(0.07, 1.7, 0.5, 0.02), side * 0.39, 0.9, 0));
    for (const y of [0.62, 1.2]) old.add("wood", put(board(0.72, 0.05, 0.46, 0.015), 0, y, 0));
    for (const [y, count] of [[0.12, 5], [0.65, 4], [1.23, 3]] as const) for (let i = 0; i < count; i++) old.add("paper", put(board(0.46, 0.055, 0.34, 0.01), (i % 2) * 0.03 - 0.02, y + 0.03 + i * 0.062, 0.03, { turn: ((i * 7) % 5) * 0.03 - 0.06 }), i % 2 ? "#fff6df" : "#e6dcc3");
    // Two chimneys and a knob: it has stood in a hall with pillars.
    for (const side of [-1, 1]) old.add("wood", ball(0.075, side * 0.36, 1.92, 0.1));
    const parcel = new Workbench("open box like all the others");
    const card = "#d9a864";
    parcel.add("card", put(board(0.8, 0.04, 0.6, 0.01), 0, 0.02, 0), card);
    for (const side of [-1, 1]) parcel.add("card", put(board(0.8, 0.5, 0.035, 0.01), 0, 0.27, side * 0.29), card).add("card", put(board(0.035, 0.5, 0.6, 0.01), side * 0.39, 0.27, 0), card).add("card", put(board(0.26, 0.03, 0.58, 0.01), side * 0.5, 0.47, 0, { lean: -side * 0.55 }), "#e8bd7c");
    parcel.add("card", put(board(0.8, 0.03, 0.24, 0.01), 0, 0.43, 0.38, { tilt: 0.75 }), "#e8bd7c").add("paper", put(board(0.5, 0.3, 0.36, 0.01), 0, 0.2, 0), "#fff6df");
    const plant = new Workbench("plant that has moved in").add("gloss", put(turned(0.13, 0.095, 0.2, 20, 0.02), 0, 0.1, 0), "#e2604e").add("felt", put(turned(0.11, 0.11, 0.02, 18, 0.004), 0, 0.2, 0), "#6a4a3a");
    for (let i = 0; i < 6; i++) plant.add("felt", ball(0.1, 0, 0.14, 0, [0.5, 1.6, 0.18], 12).rotateX(0.35 + (i % 2) * 0.35).rotateY(i * 1.05).translate(0, 0.2, 0), i % 2 ? "#5fa364" : "#7cbf6a");
    const can = new Workbench("small watering can").add("gloss", put(turned(0.09, 0.1, 0.16, 18, 0.015), 0, 0, 0), "#4a82bd").add("gloss", put(turned(0.018, 0.03, 0.24, 10, 0.005), 0.15, 0.05, 0, { lean: -0.95 }), "#4a82bd");
    for (let i = 0; i < 3; i++) can.add("gloss", ball(0.014, 0.27 + i * 0.03, 0.06 - i * 0.075, (i - 1) * 0.02, [0.8, 1.6, 0.8], 8), "#a9e3f2");
    const [cupboard, box, leaves, water, paper] = await Promise.all([old.glue(), parcel.glue(), plant.glue(), can.glue(), new Workbench("one serious paper").add("paper", board(0.34, 0.03, 0.26, 0.008), "#fff6df").add("felt", put(turned(0.035, 0.035, 0.014, 14, 0.004), 0.09, 0.018, 0.06), "#e2604e").glue()]);
    return { cupboard, box, leaves, water, paper };
  },
  pose: (stage, { cupboard, box, leaves, water, paper }, time) => {
    const { side } = stage;
    lay(cupboard, [side * 0.45, 0, -0.45], { turn: -side * 0.2 });
    lay(box, [-side * 0.3, 0, 0.7], { turn: side * 0.15 }, 0.85);
    lay(leaves, [-side * 0.46, 0, -0.42], {}, 1.35);
    const part = time % EVERY;
    const { takes, puts, turns, waters, done } = MOVES;
    const over = smoothstep(takes, puts, part), toPlant = smoothstep(puts + 0.1, turns, part), pours = smoothstep(waters - 0.4, waters, part) * (1 - smoothstep(done - 0.5, done - 0.1, part)), back = smoothstep(done, EVERY, part);
    const busy = over * (1 - toPlant);
    // From the cupboard over the box to the plant, and back again.
    const turn = side * (1.9 - over * 2.35 - toPlant * 1.55 + back * 2.0);
    const clerk: Person = { x: side * 0.08, z: 0.12, size: 1.35, turn: turn * (1 - back) + side * 1.9 * back, tilt: 0.06 * busy, nods: 0.18, color: COATS.penguin, arms: [{ fore: 1.25, out: -0.2 }, { fore: 1.25, out: -0.2 }] };
    stage.person(clerk, "officeWorker", side);
    const hold = new THREE.Object3D();
    stage.pin(hold, clerk, [0, 0.47, 0.33]);
    const drops = smoothstep(puts - 0.25, puts + 0.1, part);
    lay(paper, between(hold.position.toArray() as [number, number, number], [-side * 0.3, 0.33, 0.7], drops, 0.05), { turn: clerk.turn! }, part < puts + 0.2 ? smoothstep(0, 0.3, part) : 0);
    lay(water, hold.position.toArray(), { turn: clerk.turn! + (side > 0 ? -Math.PI / 2 : -Math.PI / 2), lean: -0.45 * pours }, smoothstep(turns - 0.3, turns, part) * (1 - back));
    leaves.scale.y = 1.35 * (1 + pours * 0.07);
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, MOVES.puts, EVERY)) audio.tock(0, 0.4);
  },
});
