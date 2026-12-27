import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import { board, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { counter, HATCH } from "./counter.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const FUR = "#eba75e";
/** For a mountain of them: a dog in as few triangles as it can be told from a cat. */
function dogCoin(bench: Workbench, at: (geometry: THREE.BufferGeometry) => THREE.BufferGeometry, isPale: boolean): void {
  const add = (geometry: THREE.BufferGeometry, color: string) => bench.add("gloss", at(geometry), color);
  add(put(turned(0.2, 0.2, 0.06, 16, 0.016), 0, 0, 0, { tilt: Math.PI / 2 }), isPale ? "#ffdc74" : "#ffc83d");
  add(ball(0.1, 0, -0.01, 0.035, [1.1, 0.95, 0.35], 10), FUR);
  for (const side of [-1, 1]) add(put(plain(new THREE.ConeGeometry(0.04, 0.08, 5)).scale(1, 1, 0.5), side * 0.07, 0.1, 0.035, { lean: -side * 0.3 }), FUR).add("gloss", at(ball(0.015, side * 0.04, 0.02, 0.07, [1, 1, 0.5], 6)), "#3a2430");
  add(ball(0.05, 0, -0.04, 0.055, [1.1, 0.8, 0.5], 8), "#fff3df").add("gloss", at(ball(0.016, 0, -0.015, 0.078, [1.2, 0.9, 0.6], 6)), "#3a2430");
}
/** Round at the bottom, and steep. */
function mountain(name: string, count: number, wide: number, high: number): Promise<THREE.Group> {
  const bench = new Workbench(name);
  const random = new Random(name);
  bench.add("gloss", plain(new THREE.ConeGeometry(wide * 0.88, high * 0.94, 16).translate(0, high * 0.47, 0)), "#e5a52c");
  for (let i = 0; i < count; i++) {
    const up = (i + 0.5) / count;
    const out = wide * (1 - up) * 0.92;
    const turn = i * 2.4;
    const [tilt, lean] = [random.range(-0.75, -0.25), random.range(-0.5, 0.5)];
    dogCoin(bench, (geometry) => geometry.rotateZ(lean).rotateX(tilt).rotateY(turn).translate(Math.sin(turn) * out, high * up * 0.96 + 0.06, Math.cos(turn) * out), i % 3 === 0);
  }
  return bench.glue();
}
const slippers = (): Promise<THREE.Group> => {
  const bench = new Workbench("slippers");
  for (const side of [-1, 1]) bench.add("felt", ball(0.11, side * 0.115, 0.05, 0.2, [0.95, 0.62, 1.35], 14), "#7fb0e8").add("plush", ball(0.075, side * 0.115, 0.1, 0.13, [1, 0.6, 0.9], 10), "#fff6e8");
  return bench.glue();
};
/** The same coat in both halls, and the same slippers. */
const AT_HOME = { size: 1.42, color: DUCKS.whale };

const FALLS = { every: 1.5, lands: 0.55 };
/** Somebody opens the front door, and there they are. One more comes down the hill of them. */
export const halfTheDogs = scene({
  still: 1,
  make: async () => {
    const bench = new Workbench("somebody's front door");
    for (const side of [-1, 1]) bench.add("gloss", put(board(0.16, 2.12, 0.24, 0.04), side * 0.68, 1.06, 0), "#fff6e8");
    bench.add("gloss", put(board(1.62, 0.18, 0.28, 0.04), 0, 2.16, 0), "#fff6e8").add("felt", put(board(1.2, 2.04, 0.04, 0.01), 0, 1.02, -0.5), "#ffd98a").add("gloss", put(board(1.2, 0.06, 0.6, 0.02), 0, 0.03, -0.2), "#c98d5c");
    bench.add("gloss", put(board(1.06, 2, 0.08, 0.03), 0, 0, 0, { turn: -1.2 }).translate(0.8, 1.04, 0.42), "#5fa3b8");
    const [door, hill, large, one, feet] = await Promise.all([bench.glue(), mountain("mountain of dogs", 48, 0.95, 0.98), coin("dog", 0.3), mountain("one dog more", 1, 0.02, 0.02), slippers()]);
    return { door, hill, large, one, feet };
  },
  pose(stage, { door, hill, large, one, feet }, time) {
    lay(door, [0, 0, -0.75]);
    lay(hill, [0, 0, 0.32]);
    lay(large, [-0.36, 0.31, 1.12], { tilt: -0.22, turn: 0.15, lean: -0.12 });
    const part = time % FALLS.every;
    const falls = clamp(part / FALLS.lands, 0, 1);
    const rolls = clamp((part - FALLS.lands) / (FALLS.every - FALLS.lands), 0, 1);
    lay(one, [0.1 + rolls * 0.5, 0.92 + (1 - falls ** 2) * 1.5 - rolls ** 1.3 * 0.8, 0.42 + rolls * 0.75], { lean: -rolls * 6 - falls }, 1.35);
    const starts = Math.sin(clamp((part - FALLS.lands) / 0.4, 0, 1) * Math.PI);
    const owner: Person = { ...AT_HOME, x: 0, y: 0.42 + starts * 0.04, z: -0.72, nods: 0.32, looks: Math.sin(time * 1.4) * 0.35, arms: [{ out: 0.6 + starts * 0.7, fore: 0.5 }, { out: 0.6 + starts * 0.7, fore: 0.5 }] };
    stage.person(owner);
    stage.pin(feet, owner, [0, 0, 0]);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, FALLS.lands, FALLS.every)) audio.pop(1.4, 0.45);
  },
});

/** How much larger than usual the bottle of air is, or nobody can read what it is. */
const BOTTLE = 1.35;
const TIPS = { every: 5.4, up: 0.5, over: 1.4, gives: 2, given: 2.7, back: 4.4 };
/** They are tipped in, and bottles of air for people who can't breathe come out of the other end. */
export const forHospitals = scene({
  still: 3.2,
  make: async () => {
    const barrow = new Workbench("wheelbarrow").add("gloss", put(board(0.56, 0.06, 0.74, 0.025), 0, 0.36, 0.1), "#5fa364");
    for (const side of [-1, 1]) barrow.add("gloss", put(board(0.05, 0.28, 0.76, 0.02), side * 0.29, 0.48, 0.1, { lean: -side * 0.18 }), "#5fa364").add("wood", put(turned(0.028, 0.028, 0.72, 10, 0.01), side * 0.24, 0.42, -0.55, { tilt: Math.PI / 2 - 0.12 })).add("wood", put(board(0.05, 0.32, 0.05, 0.015), side * 0.2, 0.18, -0.12));
    barrow.add("gloss", put(turned(0.17, 0.17, 0.08, 20, 0.025), 0, 0.17, 0.52, { lean: Math.PI / 2 }), "#4a3a6a").add("gloss", put(turned(0.07, 0.07, 0.1, 14, 0.02), 0, 0.17, 0.52, { lean: Math.PI / 2 }), "#ffc83d");
    const bottle = new Workbench("bottle of oxygen").add("gloss", put(turned(0.13, 0.14, 0.58, 24, 0.05), 0, 0.3, 0), "#7cc4ee").add("gloss", ball(0.13, 0, 0.58, 0, [1, 0.7, 1]), "#ffffff").add("gloss", put(turned(0.04, 0.04, 0.12, 12, 0.01), 0, 0.7, 0), "#c9d3df").add("gloss", put(board(0.16, 0.05, 0.05, 0.02), 0, 0.77, 0), "#e2604e");
    const [shop, cart, load, air, feet] = await Promise.all([counter({ wall: "#f4fbff", trim: "#6fbdb0", sign: "HOSPITAL" }), barrow.glue(), mountain("a barrow of dogs", 16, 0.34, 0.34), bottle.glue(), slippers()]);
    const { mesh } = new Label([{ text: "AIR", size: 150 }], 0.25, 0.17, { background: "#ffffff", ink: "#2f6f9f" }, 0.25);
    mesh.position.set(0, 0.32, 0.142);
    air.add(mesh);
    return { shop, cart, load, air, feet };
  },
  pose(stage, { shop, cart, load, air, feet }, time) {
    const part = time % TIPS.every;
    const tips = smoothstep(TIPS.up, TIPS.over, part) * (1 - smoothstep(TIPS.back, TIPS.back + 0.7, part));
    lay(shop, [0.04, 0, -0.75]);
    lay(cart, [0, tips * 0.2, 0.16], { turn: 2.1, tilt: tips * 0.6 });
    // Over the edge of it, and up into the hatch, as dogs do.
    const goes = smoothstep(TIPS.over - 0.35, TIPS.gives, part);
    lay(load, [0.02 + goes * 0.1, 0.38 + goes * (HATCH.hole.bottom - 0.3) + Math.sin(goes * Math.PI) * 0.3, 0.13 - goes * 0.8], {}, goes >= 1 ? 0 : 1 - smoothstep(TIPS.every - 0.01, TIPS.every, part));
    if (part > TIPS.back + 0.7) lay(load, [0.02, 0.38, 0.13], {}, smoothstep(TIPS.back + 0.7, TIPS.every, part));
    const gives = smoothstep(TIPS.gives, TIPS.given, part);
    lay(air, [0.32, HATCH.hole.bottom + 0.02, -0.66 + gives * 0.3], { lean: Math.sin(clamp((part - TIPS.given) / 0.6, 0, 1) * Math.PI * 3) * 0.08 * (1 - clamp((part - TIPS.given) / 0.6, 0, 1)) }, BOTTLE * gives * (1 - smoothstep(TIPS.every - 0.4, TIPS.every, part)));
    const owner: Person = { ...AT_HOME, size: 1.05, x: -0.36, z: 0.5, turn: 2.05, tilt: tips * 0.12, looks: -0.7 * gives, nods: 0.1, arms: [{ out: 0.05, fore: 0.7 + tips * 0.9 }, { out: 0.05, fore: 0.7 + tips * 0.9 }] };
    stage.person(owner);
    stage.pin(feet, owner, [0, 0, 0]);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, TIPS.over, TIPS.every)) audio.plate();
    if (comesRound(before, time, TIPS.given, TIPS.every)) audio.pop(0.8, 0.5);
  },
});
