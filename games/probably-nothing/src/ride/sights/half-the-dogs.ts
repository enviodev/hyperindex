import * as THREE from "three";
import { clamp, lerp, Random, smoothstep } from "../../engine/math.ts";
import { board, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { counter, HATCH } from "./counter.ts";
import { type Lap, passes } from "./laps.ts";
import { DUCKS, flies, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { lasts } from "./sight.ts";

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
  for (const side of [-1, 1]) bench.add("felt", ball(0.12, side * 0.14, 0.03, 0.29, [0.95, 0.62, 1.35], 14), "#7fb0e8").add("plush", ball(0.08, side * 0.14, 0.09, 0.34, [1, 0.6, 0.9], 10), "#fff6e8");
  return bench.glue();
};
/** The same coat in both halls, and the same slippers. */
const AT_HOME = { size: 1.42, color: DUCKS.whale };

const FALLS = { every: 1.5, lands: 0.55, sinks: 1.24 };
/** Behind the owner, over the board above the door, and down on the top of the hill. */
const [FROM, TO] = [[0.24, 1.36, -1.37], [0.1, 0.92, 0.42]] as const;
const HIGH = 1.75;
/** Now and then one stays on the owner's bill for a moment, right before both eyes. */
const ON_THE_BILL = { from: 0.4, until: 0.85, lands: 1.1, high: 1.1, at: [0.02, 1.78, -0.14] } as const;
const dogLandsAt = ({ isFumble }: Pick<Lap, "isFumble">): number => (isFumble ? ON_THE_BILL.lands : FALLS.lands);
/** Somebody opens the front door, and there they are. One more comes down the hill of them. */
export const halfTheDogs = scene({
  still: 1,
  make: async () => {
    const bench = new Workbench("somebody's front door");
    for (const side of [-1, 1]) bench.add("gloss", put(board(0.16, 2.12, 0.24, 0.04), side * 0.68, 1.06, 0), "#fff6e8");
    bench.add("gloss", put(board(1.62, 0.18, 0.28, 0.04), 0, 2.16, 0), "#fff6e8").add("felt", put(board(1.2, 2.04, 0.04, 0.01), 0, 1.02, -0.68), "#ffd98a").add("gloss", put(board(1.2, 0.06, 0.78, 0.02), 0, 0.03, -0.29), "#c98d5c");
    bench.add("gloss", put(board(1.06, 2, 0.08, 0.03), 0, 0, 0, { turn: -1.2 }).translate(0.8, 1.04, 0.42), "#5fa3b8");
    const [door, hill, large, one, feet] = await Promise.all([bench.glue(), mountain("mountain of dogs", 48, 0.86, 0.98), coin("dog", 0.3), mountain("one dog more", 1, 0.02, 0.02), slippers()]);
    return { door, hill, large, one, feet };
  },
  pose(stage, { door, hill, large, one, feet }, time) {
    lay(door, [0, 0, -0.75]);
    lay(hill, [0, 0, 0.32]);
    lay(large, [-0.3, 0.31, 1.08], { tilt: -0.22, turn: 0.15, lean: -0.12 });
    const { part, isFumble } = stage.lap(time, FALLS.every);
    const lands = dogLandsAt({ isFumble });
    const falls = clamp(part / lands, 0, 1);
    const rolls = clamp((part - lands) / (FALLS.sinks - lands), 0, 1);
    const sinks = smoothstep(FALLS.sinks, FALLS.every, part);
    lay(one, FROM, {}, 1.35);
    if (isFumble && part < lands) {
      flies(one, clamp(part / ON_THE_BILL.from, 0, 1), ON_THE_BILL.at, {}, ON_THE_BILL.high);
      flies(one, clamp((part - ON_THE_BILL.until) / (lands - ON_THE_BILL.until), 0, 1), TO, { lean: -1 }, 0.15);
    } else {
      // Fast as long as the door is before it, so that one has time to see it come down.
      flies(one, falls * (1.4 - 0.4 * falls), TO, { lean: -1 }, HIGH);
      lay(one, [one.position.x + rolls * 0.42, one.position.y - rolls ** 1.3 * 0.7, one.position.z + rolls * 0.6], { lean: -rolls * 5 - falls }, 1.35);
    }
    // In between the others, at the foot of the hill.
    flies(one, sinks, [0.1, 0.22, 0.4], { lean: -6, tilt: -0.5 });
    const starts = Math.sin(clamp((part - lands) / 0.4, 0, 1) * Math.PI);
    const owner: Person = { ...AT_HOME, x: 0, y: 0.42 + starts * 0.04, z: -0.72, nods: 0.32, looks: Math.sin(time * 1.4) * 0.35, arms: [{ out: 0.6 + starts * 0.7, fore: 0.5 }, { out: 0.6 + starts * 0.7, fore: 0.5 }] };
    stage.person(owner);
    stage.pin(feet, owner, [0, 0, 0]);
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, dogLandsAt, { every: FALLS.every, seed })) audio.pop(1.4, 0.45);
  },
});

/** How much larger than usual the bottle of air is, or nobody can read what it is. */
const BOTTLE = 1.35;
const TIPS = { every: 5.4, up: 0.5, over: 1.4, gives: 2, given: 2.7, back: 4.1, carried: 4.7 };
/** Behind the dark of the hatch. */
const INSIDE = -1.15;
/** They are tipped in, and bottles of air for people who can't breathe come out of the other end. */
export const forHospitals = scene({
  still: 3.2,
  make: async () => {
    const barrow = new Workbench("wheelbarrow").add("gloss", put(board(0.56, 0.06, 0.74, 0.025), 0, 0.36, 0.1), "#5fa364");
    for (const side of [-1, 1]) barrow.add("gloss", put(board(0.05, 0.28, 0.76, 0.02), side * 0.29, 0.48, 0.1, { lean: -side * 0.18 }), "#5fa364").add("wood", put(turned(0.028, 0.028, 0.56, 10, 0.01), side * 0.32, 0.42, -0.43, { tilt: Math.PI / 2 - 0.12 })).add("wood", put(board(0.05, 0.32, 0.05, 0.015), side * 0.2, 0.18, -0.12));
    barrow.add("gloss", put(turned(0.17, 0.17, 0.08, 20, 0.025), 0, 0.17, 0.52, { lean: Math.PI / 2 }), "#4a3a6a").add("gloss", put(turned(0.07, 0.07, 0.1, 14, 0.02), 0, 0.17, 0.52, { lean: Math.PI / 2 }), "#ffc83d");
    const bottle = new Workbench("bottle of oxygen").add("gloss", put(turned(0.13, 0.14, 0.58, 24, 0.05), 0, 0.3, 0), "#7cc4ee").add("gloss", ball(0.13, 0, 0.58, 0, [1, 0.7, 1]), "#ffffff").add("gloss", put(turned(0.04, 0.04, 0.12, 12, 0.01), 0, 0.7, 0), "#c9d3df").add("gloss", put(board(0.16, 0.05, 0.05, 0.02), 0, 0.77, 0), "#e2604e");
    const [shop, cart, load, air, feet] = await Promise.all([counter({ wall: "#f4fbff", trim: "#6fbdb0", sign: "HOSPITAL" }), barrow.glue(), mountain("a barrow of dogs", 16, 0.34, 0.34), bottle.glue(), slippers()]);
    const { mesh } = new Label([{ text: "AIR", size: 150 }], 0.25, 0.17, { background: "#ffffff", ink: "#2f6f9f" }, 0.25);
    mesh.position.set(0, 0.32, 0.142);
    air.add(mesh);
    return { shop, cart, load, air, feet };
  },
  pose(stage, { shop, cart, load, air, feet }, time) {
    const { part } = stage.lap(time, TIPS.every);
    const tips = smoothstep(TIPS.up, TIPS.over, part) * (1 - smoothstep(TIPS.back, TIPS.back + 0.7, part));
    lay(shop, [0.04, 0, -0.75]);
    lay(cart, [0.22, tips * 0.2, -0.01], { turn: 2.35, tilt: tips * 0.6 });
    const gives = lasts(part, TIPS.gives, TIPS.given, TIPS.every, TIPS.every - TIPS.carried);
    const settles = clamp((part - TIPS.given) / 0.6, 0, 1);
    lay(air, [0.32, HATCH.hole.bottom + 0.02, lerp(INSIDE, -0.36, gives)], { lean: Math.sin(settles * Math.PI * 3) * 0.08 * (1 - settles) }, BOTTLE);
    air.visible = gives > 0;
    const owner: Person = { ...AT_HOME, size: 1.05, x: -0.38, z: 0.68, turn: 2.35, tilt: tips * 0.12, looks: -0.7 * gives, nods: 0.1, arms: [{ out: 0.05, fore: 0.7 + tips * 0.9 }, { out: 0.05, fore: 0.7 + tips * 0.9 }] };
    stage.person(owner);
    stage.pin(feet, owner, [0, 0, 0]);
    // Over the edge of it, and up into the hatch, as dogs do. The next ones come later.
    const goes = smoothstep(TIPS.over - 0.35, TIPS.gives, part);
    lay(load, [0.14, 0.38, 0.07]);
    if (part < TIPS.carried) lay(load, [0.14, 0.38 + goes * (HATCH.hole.bottom - 0.3) + Math.sin(goes * Math.PI) * 0.3, lerp(0.07, INSIDE, goes)]);
    else stage.fromBehind(load, owner, (part - TIPS.carried) / (TIPS.every - 0.1 - TIPS.carried));
  },
  sounds(audio, before, time, seed) {
    const laps = { every: TIPS.every, seed };
    if (passes(before, time, TIPS.over, laps)) audio.plate();
    if (passes(before, time, TIPS.given, laps)) audio.pop(0.8, 0.5);
  },
});
