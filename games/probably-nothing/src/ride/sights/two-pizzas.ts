import type * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person, springs } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { longArm } from "./long-arm.ts";
import { COATS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";

/** Seconds: the pizzas come in, the coins go out, and somebody is glad. */
const EVERY = 7;
const COMES = { from: 0.3, to: 1.5 };
const PAYS = { from: 1.9, to: 3.3 };
const TOP = 0.56;

/** How much larger than usual the boxes are: on a phone the word on them is read from the hall before. */
const BOXES = 1.36;
/** Somebody has laid the table. An arm brings two pizzas, and takes ten thousand coins with it. */
export const twoPizzas = scene({
  still: 4.4,
  make: async () => {
    const [table, pizzas, coins, front, arm] = await Promise.all([laidTable(), pizzaBoxes(), heapOfCoins(), coin("bitcoin", 0.19), longArm("#5fa364", "#ffe2bd")]);
    coins.add(front);
    front.position.set(-0.1, 0.2, 0.3);
    front.rotation.x = -0.25;
    return { table, pizzas, coins, arm };
  },
  pose(stage, { table, pizzas, coins, arm }, time) {
    const part = time % EVERY;
    const comes = smoothstep(COMES.from, COMES.to, part);
    const pays = smoothstep(PAYS.from, PAYS.to, part);
    const again = smoothstep(EVERY - 0.35, EVERY - 0.1, part);
    lay(table, [-0.05, 0, 0.1]);
    lay(pizzas, [0.32 + (1 - comes) * 1.5, TOP, -0.02], { turn: -0.12 }, (1 - again) * BOXES);
    lay(coins, [-0.42 + pays * 2.1, TOP, 0.18 + Math.sin(pays * Math.PI) * 0.14], { turn: pays * 0.4 }, pays >= 1 ? 0 : springs(clamp((part + 0.25) / 0.5, 0, 1)));
    // It leaves with the coins before it.
    const reach = pays > 0 ? 0.62 + pays * 1.6 : 0.62 + (1 - comes) * 1.5;
    lay(arm, [reach - pays * 0.3, TOP + 0.13 - pays * 0.02, pays > 0 ? 0.3 : 0.05], { turn: -Math.PI / 2 });
    const glad = pays * (1 - again) * Math.abs(Math.sin((part - PAYS.to) * 5));
    const eater: Person = { x: -0.3, z: -0.5, y: 0.02 + glad * 0.09, size: 1.42, turn: 0.1, looks: 0.55 * (1 - pays), nods: 0.16, arms: [{ out: 0.5 + pays * (1.3 + glad * 0.5), fore: 0.6 }, { out: 0.5 + pays * (1.3 + glad * 0.5), fore: 0.6 }], color: COATS.whale };
    stage.person(eater);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, COMES.to, EVERY)) audio.pop(0.8, 0.5);
    if (comesRound(before, time, PAYS.from + 0.3, EVERY)) audio.plate();
  },
});

function laidTable(): Promise<THREE.Group> {
  const bench = new Workbench("laid table");
  bench.add("gingham", put(board(1.5, 0.05, 0.82, 0.02), 0, TOP - 0.025, 0), "#ff9f94").add("gingham", put(board(1.5, 0.2, 0.02, 0.006), 0, TOP - 0.11, 0.41), "#ff9f94");
  for (const x of [-0.62, 0.62]) for (const z of [-0.3, 0.3]) bench.add("wood", put(turned(0.045, 0.035, TOP - 0.05, 12, 0.01), x, (TOP - 0.05) / 2, z));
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
