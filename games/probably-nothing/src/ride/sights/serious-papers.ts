import * as THREE from "three";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import type { Arm, Person } from "../rooms/people.ts";
import { board, put, turned, Workbench } from "../../world/workshop.ts";
import { type Lap, passes } from "./laps.ts";
import { DUCKS, flies, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { steps } from "./sight.ts";

const EVERY = 6;
const MOVES = { takes: 0.5, puts: 1.7, turns: 2.3, waters: 2.9, done: 5.2 };
/** Now and then the plant is watered with the paper, until somebody notices. Then everything after that is later. */
const WRONG = { turns: 1.4, notices: 2.05, puts: 2.75, back: 3.4, waters: 3.75 };
const putsAt = ({ isFumble }: Pick<Lap, "isFumble">): number => (isFumble ? WRONG.puts : MOVES.puts);
/** Seconds from and to: the can is taken from beside the plant and put down there, and the next paper is pushed forward from behind. */
const [CAN, CAN_AWAY, PAPER] = [[2.05, 2.5], [4.7, 5.15], [4.6, 5.2]] as const;
/** On top of the others, in the cupboard. */
const SHELF = { y: 1.44, z: 0.08, behind: -0.55 };
const along = (part: number, [from, to]: readonly [number, number]): number => clamp((part - from) / (to - from), 0, 1);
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
    lay(cupboard, [side * 0.5, 0, -0.62], { turn: -side * 0.2 });
    lay(box, [-side * 0.26, 0, 1.02], { turn: side * 0.15 }, 0.85);
    lay(leaves, [-side * 0.46, 0, -0.42], {}, 1.35);
    const { part, isFumble } = stage.lap(time, EVERY);
    const { takes, done } = MOVES;
    const puts = putsAt({ isFumble });
    const [turned, waters] = isFumble ? [WRONG.back, WRONG.waters] : [MOVES.turns, MOVES.waters];
    const later = turned - MOVES.turns;
    const over = smoothstep(takes, MOVES.puts, part), back = smoothstep(done, EVERY, part);
    const wrong = isFumble ? smoothstep(MOVES.takes, WRONG.turns, part) * (1 - smoothstep(WRONG.notices, WRONG.puts - 0.1, part)) : 0;
    const toPlant = wrong + smoothstep(puts + 0.1, turned, part);
    const pours = smoothstep(waters - 0.4, waters, part) * (1 - smoothstep(done - 0.75, done - 0.35, part));
    const busy = over * (1 - toPlant);
    // From the cupboard over the box to the plant, and back again.
    const turn = side * (1.9 - over * 2.35 - toPlant * 1.55 + back * 2.0);
    const holds = (hand: -1 | 1): Arm => ({ fore: 1.25, out: -0.2, to: [hand * 0.15, 0.46, 0.31], reaches: smoothstep(0.3, takes, part) * (1 - smoothstep(puts - 0.2, puts, part)) });
    const clerk: Person = { x: side * 0.08, y: steps(back), z: 0.12, size: 1.35, turn: turn * (1 - back) + side * 1.9 * back, tilt: 0.06 * busy, nods: 0.18, color: DUCKS.coldStorage, arms: [holds(-1), holds(1)] };
    stage.person(clerk);
    const [forPaper, forCan] = [new THREE.Object3D(), new THREE.Object3D()];
    stage.pin(forPaper, clerk, [0, 0.47, 0.36]);
    stage.pin(forCan, clerk, [0, 0.47, 0.33]);
    // Out of the cupboard, into a wing, and in between the others in the box.
    const drops = smoothstep(puts - 0.25, puts + 0.1, part), sinks = clamp((part - puts - 0.1) / 0.12, 0, 1);
    const isNext = part > PAPER[0];
    lay(paper, [0, SHELF.y, lerp(SHELF.behind, SHELF.z, isNext ? along(part, PAPER) : 1)]);
    paper.position.applyAxisAngle(cupboard.up, cupboard.rotation.y).add(cupboard.position);
    paper.rotation.y = cupboard.rotation.y;
    if (!isNext) {
      flies(paper, smoothstep(0.02, takes, part), forPaper.position.toArray(), { turn: clerk.turn!, tilt: wrong * 0.6 }, 0.16);
      flies(paper, drops, [-side * 0.26, 0.33 - sinks * 0.08, 1.02], { turn: side * 0.15 }, 0.05);
    }
    paper.visible = isNext || sinks < 1;
    lay(water, [-side * 0.24, 0.085, -0.66], { turn: Math.PI / 2 });
    flies(water, smoothstep(0, 1, along(part - later, CAN)) - smoothstep(0, 1, along(part, CAN_AWAY)), forCan.position.toArray(), { turn: clerk.turn! - Math.PI / 2, lean: -0.45 * pours }, 0.08);
    leaves.scale.y = 1.35 * (1 + pours * 0.07);
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, putsAt, { every: EVERY, seed })) audio.tock(0, 0.4);
  },
});
