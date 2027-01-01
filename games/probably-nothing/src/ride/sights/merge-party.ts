import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { passes } from "./laps.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { sway } from "./sight.ts";

// The night on which the machines were switched off: before anybody knows that it has worked, and after.

const INK = "#3a2f3c";
const WHITE = "#fffaf0";
/** Two pandas cheek to cheek, on a screen on two legs. What it is about stands over them. */
async function screen(areGlad: boolean): Promise<THREE.Group> {
  const bench = new Workbench(`screen with pandas ${areGlad}`);
  bench.add("paint", put(board(1.46, 1.02, 0.12, 0.05), 0, 1.78, 0), "#4a5a94", 0.1).add("matt", put(board(1.28, 0.84, 0.03, 0.02), 0, 1.78, 0.06), areGlad ? "#ffe08a" : "#bfe6ea");
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.08, 1.3, 0.08, 0.03), side * 0.5, 0.65, -0.04), "#4a5a94", 0.1).add("paint", put(board(0.1, 0.07, 0.6, 0.03), side * 0.5, 0.04, 0), "#4a5a94", 0.1);
    const [x, y] = [side * 0.27, 1.72];
    bench.add("felt", ball(0.29, x, y, 0.08, [1.06, 0.94, 0.3], 20), WHITE);
    for (const ear of [-1, 1]) {
      bench.add("felt", ball(0.1, x + ear * 0.21, y + 0.23, 0.07, [1, 1, 0.5], 12), INK);
      bench.add("felt", ball(0.075, x + ear * 0.11, y + 0.02, 0.155, [0.95, 1.3, 0.4], 12), INK);
      // Awake, or two arcs for whoever is laughing.
      if (areGlad) bench.add("felt", put(plain(new THREE.TorusGeometry(0.034, 0.012, 6, 12, Math.PI)), x + ear * 0.11, y + 0.01, 0.188), WHITE);
      else bench.add("felt", ball(0.028, x + ear * 0.11, y + 0.03, 0.182, [1, 1, 0.5], 10), WHITE);
    }
    bench.add("felt", ball(0.035, x, y - 0.075, 0.18, [1.3, 0.8, 0.6], 10), INK);
  }
  const { mesh: sign } = new Label([{ text: areGlad ? "IT WORKED!" : "THE BIG SWITCH", size: 115 }], 1, 0.19, { background: "#fff6df", ink: "#4a3a6a", border: "#d9793f" }, 0.25);
  sign.position.set(0, 2.2, 0.09);
  return (await bench.glue()).add(sign);
}
const mug = (color: string): Promise<THREE.Group> =>
  new Workbench(`mug ${color}`).add("gloss", put(turned(0.13, 0.12, 0.26, 20, 0.02), 0, 0.02, 0), color).add("gloss", put(turned(0.105, 0.105, 0.02, 18, 0.004), 0, 0.15, 0), WHITE).add("gloss", put(plain(new THREE.TorusGeometry(0.075, 0.024, 7, 16)), 0.14, 0.02, 0), color).glue();

/** Seconds from one breath to the next, which nobody lets out. */
const BREATH = 3.4;
/** Three mugs in the air before one screen, and nobody drinks. It makes no sound at all. */
export const heldBreath = scene({
  still: 1.7,
  looksAt: 1.4,
  make: async () => {
    const [pandas, left, middle, right] = await Promise.all([screen(false), mug("#e2604e"), mug("#f2b93c"), mug("#5fa364")]);
    return { pandas, left, middle, right };
  },
  pose: (stage, { pandas, left, middle, right }, time) => {
    lay(pandas, [-0.06, 0, -0.62]);
    const { part } = stage.lap(time, BREATH);
    const held = sway(part, BREATH);
    const glance = smoothstep(0.7, 1, part) * (1 - smoothstep(2, 2.3, part));
    const tremble = Math.sin(time * 31) * 0.012 * held;
    const standing = { size: 1.12, stretch: held * 0.07 };
    const up = 2.55 + held * 0.12;
    const three: Person[] = [
      { ...standing, x: -0.62, z: 0.4, turn: 0.9, looks: 0.55 - glance * 1.3, color: DUCKS.whale, arms: [{ out: 0.15 }, { fore: up, out: 0.2 }] },
      { ...standing, x: 0.08, z: -0.14, turn: 0.1, looks: 0.15 - glance * 0.3, color: DUCKS.crab, arms: [{ fore: up - 0.75, out: -0.1 }, { out: 0.15 }] },
      { ...standing, x: 0.66, z: 0.42, turn: -0.9, looks: -0.55 + glance * 1.3, color: DUCKS.coldStorage, arms: [{ fore: up, out: 0.2 }, { out: 0.15 }] },
    ];
    for (const person of three) stage.person(person);
    stage.hold(left, three[0]!, 1, { lean: tremble * 4 }, [0.1, 0.15 + tremble, 0]);
    stage.hold(middle, three[1]!, 0, { lean: -tremble * 4 }, [-0.05, -tremble, 0.05]);
    stage.hold(right, three[2]!, 0, { lean: tremble * 3 }, [-0.05, -0.05 + tremble, 0.1]);
  },
});

/** Pieces of paper in the air, and seconds that each is under way. */
const PAPERS = { count: 26, falls: 2.6 };
const PAPER_COLORS = ["#e2604e", "#f2b93c", "#5fa364", "#4a82bd", "#f0909c"].map((color) => new THREE.Color(color));
const CHEERS_EVERY = 0.9;
const CLAPS_EVERY = 0.75;
/** It has worked. Two of them jump, and behind them stands one who claps for the machines. */
export const theyCheer = scene({
  still: 0.3,
  looksAt: 1.3,
  make: async () => {
    const crate = new Workbench("machine that is off").add("paint", put(board(0.62, 0.6, 0.5, 0.05), 0, 0.3, 0), "#5a6aa8", 0.4).add("paint", put(turned(0.2, 0.2, 0.04, 26, 0.01), 0, 0.32, 0.25, { tilt: Math.PI / 2 }), "#3a4470", 0);
    for (let i = 0; i < 4; i++) crate.add("paint", put(board(0.34, 0.05, 0.03, 0.01), 0, 0.32, 0.275).applyMatrix4(new THREE.Matrix4().makeTranslation(0, -0.32, 0)).rotateZ((i * Math.PI) / 4).translate(0, 0.32, 0), "#c8d0ee", 0);
    const [pandas, machine, paper] = await Promise.all([screen(true), crate.glue(), new Workbench("piece of paper").add("paper", board(0.07, 0.045, 0.004, 0.001)).glue()]);
    const { geometry, material } = paper.children[0] as THREE.Mesh;
    const papers = new THREE.InstancedMesh(geometry, material, PAPERS.count);
    for (let i = 0; i < PAPERS.count; i++) papers.setColorAt(i, PAPER_COLORS[i % PAPER_COLORS.length]!);
    papers.frustumCulled = false;
    return { pandas, machine, papers };
  },
  pose: (stage, { pandas, machine, papers }, time) => {
    const { side } = stage;
    lay(pandas, [side * 0.08, 0, -0.8]);
    lay(machine, [-side * 0.54, 0, 0.6], { turn: side * 0.3 });
    for (const [i, x] of [side * 0.01, side * 0.62].entries()) {
      const hop = Math.abs(Math.sin((time / CHEERS_EVERY + i * 0.4) * Math.PI));
      stage.person({ x, z: 0.2 - i * 0.1, y: hop * 0.2, size: 0.98, turn: i ? -0.5 : 0.35, stretch: hop * 0.08, arms: [{ out: 2.5 + hop * 0.3 }, { out: 2.5 + hop * 0.3 }], color: i ? DUCKS.coldStorage : DUCKS.crab });
    }
    const apart = Math.abs(Math.sin((stage.lap(time, CLAPS_EVERY).part / CLAPS_EVERY) * Math.PI));
    stage.person({ x: -side * 0.58, z: -0.22, size: 1.45, turn: side * 0.15, looks: side * 0.1, nods: 0.12, arms: [{ fore: 1.35, out: -0.5 + apart * 0.6 }, { fore: 1.35, out: -0.5 + apart * 0.6 }], color: DUCKS.dog });
    const at = new THREE.Matrix4();
    for (let i = 0; i < PAPERS.count; i++) {
      const part = (time / PAPERS.falls + i * 0.618) % 1;
      const across = ((i * 0.377) % 1) * 2 - 1;
      papers.setMatrixAt(i, at.compose(new THREE.Vector3(side * 0.1 + across * 0.68 + Math.sin(part * 9 + i) * 0.06, 2.7 - part * 2.6, -0.4 + ((i * 0.713) % 1) * 1.1), new THREE.Quaternion().setFromEuler(new THREE.Euler(part * 14 + i, i, part * 9)), new THREE.Vector3(1, 1, 1).multiplyScalar(clamp((1 - part) * 8, 0.01, 1.3))));
    }
    papers.instanceMatrix.needsUpdate = true;
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, CLAPS_EVERY - 0.02, { every: CLAPS_EVERY, seed })) audio.pop(0.8, 0.3);
  },
});
