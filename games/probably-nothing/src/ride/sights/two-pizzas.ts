import type * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person, springs } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { counter, HATCH } from "./counter.ts";
import { type At, DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";

/** Seconds: the pizzas come out of the hatch, the coins go in, and somebody is glad. */
const EVERY = 7;
const COMES = { from: 0.4, to: 1.7 };
const PAYS = { from: 2.2, to: 3.4 };
const TOP = 0.56;
const SHELF = HATCH.hole.bottom + 0.01;

/** How much larger than usual the boxes are: on a phone the word on them is read from the hall before. */
const BOXES = 1.12;
const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
/** A shop that bakes, and a table before it. The cook pushes two pizzas over, and gets ten thousand coins for them. */
export const twoPizzas = scene({
  still: 4.4,
  looksAt: 1.1,
  touches: { shop: "the cook stands in the hatch" },
  make: async () => {
    const [shop, table, pizzas, coins, front] = await Promise.all([counter({ wall: "#ffd9a8", trim: "#e2604e", sign: "PIZZA" }), laidTable(), pizzaBoxes(), heapOfCoins(), coin("bitcoin", 0.19)]);
    coins.add(front);
    front.position.set(-0.1, 0.2, 0.3);
    front.rotation.x = -0.25;
    return { shop, table, pizzas, coins };
  },
  pose(stage, { shop, table, pizzas, coins }, time) {
    const part = time % EVERY;
    const comes = smoothstep(COMES.from, COMES.to, part);
    const pays = smoothstep(PAYS.from, PAYS.to, part);
    const again = smoothstep(EVERY - 0.5, EVERY - 0.1, part);
    lay(shop, [0.1, 0, -0.95]);
    lay(table, [0.4, 0, 0.34], {}, 0.86);
    const onTable = TOP * 0.86;
    lay(pizzas, between([0.5, SHELF, -0.6], [0.46, onTable, 0.26], comes, 0.12), { turn: -0.12 }, (0.62 + comes * 0.38) * BOXES * (1 - again) * smoothstep(0, 0.35, part));
    lay(coins, between([0.3, onTable, 0.4], [0.54, SHELF, -0.6], pays, 0.35), { turn: pays * 0.4 }, (1 - again) * springs(clamp((part + 0.25) / 0.5, 0, 1)) * (1 - pays * 0.3));
    const pushes = Math.sin(clamp((part - 0.1) / (COMES.to - 0.3), 0, 1) * Math.PI);
    stage.person({ x: -0.12, y: 0.66, z: -0.86, size: 1, turn: 0.35, tilt: pushes * 0.1, nods: 0.1 + pays * 0.2 * (1 - again), arms: [{ fore: 0.7 + pushes * 0.7, out: 0.1 }, { fore: 0.7 + pushes * 0.7, out: 0.1 }], color: DUCKS.crab });
    const glad = pays * (1 - again) * Math.abs(Math.sin((part - PAYS.to) * 5));
    const eater: Person = { x: -0.5, z: 0.68, y: 0.02 + glad * 0.09, size: 1.3, turn: 0.95, looks: 0.5 * (1 - pays), nods: 0.16, arms: [{ out: 0.4 + pays * (0.45 + glad * 0.3), fore: 0.6 }, { out: 0.4 + pays * (0.45 + glad * 0.3), fore: 0.6 }], color: DUCKS.dog };
    stage.person(eater);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, COMES.to, EVERY)) audio.pop(0.8, 0.5);
    if (comesRound(before, time, PAYS.from + 0.3, EVERY)) audio.plate();
  },
});

function laidTable(): Promise<THREE.Group> {
  const bench = new Workbench("laid table");
  bench.add("gingham", put(board(1, 0.05, 0.82, 0.02), 0, TOP - 0.025, 0), "#ff9f94").add("gingham", put(board(1, 0.2, 0.02, 0.006), 0, TOP - 0.11, 0.41), "#ff9f94");
  for (const x of [-0.4, 0.4]) for (const z of [-0.3, 0.3]) bench.add("wood", put(turned(0.045, 0.035, TOP - 0.05, 12, 0.01), x, (TOP - 0.05) / 2, z));
  return bench.glue();
}
/** One shut, and the other open on top of it, its lid towards whoever comes. */
export async function pizzaBoxes(): Promise<THREE.Group> {
  const bench = new Workbench("pizza boxes");
  const wide = 0.62;
  bench.add("card", put(board(wide, 0.09, wide, 0.015), 0, 0.045, 0), "#fff0d8").add("card", put(board(wide, 0.05, wide, 0.012), 0, 0.12, 0), "#fff6e8");
  const pizza = (geometry: THREE.BufferGeometry) => geometry.rotateX(0.28).translate(0, 0.25, 0.02);
  bench.add("matt", pizza(turned(0.29, 0.28, 0.05, 28, 0.02)), "#e0a050").add("matt", pizza(cutTorus(0.27, 0.035, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.02, 0)), "#d08a3e").add("gloss", pizza(turned(0.245, 0.245, 0.03, 28, 0.01).translate(0, 0.02, 0)), "#ffd668");
  for (let i = 0; i < 8; i++) bench.add("gloss", pizza(turned(0.047, 0.047, 0.02, 14, 0.008).translate(Math.sin(i * 2.4) * 0.066 * Math.sqrt(i + 0.6), 0.04, Math.cos(i * 2.4) * 0.066 * Math.sqrt(i + 0.6))), "#e0523f");
  for (let i = 0; i < 6; i++) bench.add("gloss", pizza(ball(0.022, Math.sin(i * 1.9 + 1) * 0.16, 0.045, Math.cos(i * 1.9 + 1) * 0.16, [1.5, 0.4, 0.8], 8)), "#5fa364");
  bench.add("card", put(board(wide, wide, 0.04, 0.012), 0, 0.42, -0.36, { tilt: -0.22 }), "#fff0d8");
  const group = await bench.glue();
  await document.fonts.load(`400 40px ${FONTS.hand}`);
  const { mesh } = new Label([{ text: "PIZZA", size: 330 }], wide * 0.95, 0.36, { background: "#fff0d8", ink: "#d9483b" }, 0.2);
  mesh.position.set(0, 0.57, -0.365);
  mesh.rotation.x = -0.22;
  group.add(mesh);
  return group;
}
function heapOfCoins(): Promise<THREE.Group> {
  const bench = new Workbench("heap of coins");
  const random = new Random("heap of coins");
  for (let i = 0; i < 46; i++) {
    const out = 0.052 * Math.sqrt(i);
    const y = Math.max(0.025, 0.36 - out * 1.05 + random.range(-0.02, 0.02));
    bench.add("gloss", put(turned(0.085, 0.085, 0.035, 14, 0.01), 0, 0, 0, { tilt: random.range(-0.35, 0.35), lean: random.range(-0.35, 0.35) }).translate(Math.sin(i * 2.4) * out, y, Math.cos(i * 2.4) * out), i % 3 ? "#f7931a" : "#ffb85c");
  }
  return bench.add("gloss", put(turned(0.06, 0.3, 0.3, 16, 0.02), 0, 0.15, 0), "#d97b12").glue();
}
