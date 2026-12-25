import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { type Glow, glowing, shine } from "./glow.ts";
import { coinJar } from "./jar.ts";
import { type At, BROWN_WOOD, COATS, CREAM_WOOD, HONEY_WOOD, lay, PALE_WOOD, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";
import { HOUSE, yellowDoor } from "./yellow-door.ts";

// The evening on which the neighbours change each other's locks.

const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
/** Its middle is at the origin. */
export function padlock(color: string): Promise<THREE.Group> {
  return new Workbench(`padlock ${color}`).add("gloss", put(board(0.24, 0.2, 0.1, 0.035), 0, 0, 0), color).add("gloss", cutTorus(0.075, 0.023, Math.PI).translate(0, 0.1, 0), "#c9d3df").add("gloss", ball(0.03, 0, 0.01, 0.05), "#4a3a6a").add("gloss", put(board(0.02, 0.06, 0.012, 0.004), 0, -0.03, 0.052), "#4a3a6a").glue();
}
const TIPTOE = 1.1;
const LEAVING = 6.6;
/** The machine goes on by itself, and three makers go out as quietly as they can. The last one looks round once. */
export const makersTiptoeOut = scene({
  still: 2.6,
  looksAt: 1.1,
  make: async () => {
    const bench = new Workbench("workshop of the makers").add("wood", put(board(1.3, 0.1, 0.6, 0.03), 0, 0.72, 0));
    for (const x of [-1, 1]) for (const z of [-1, 1]) bench.add("wood", put(board(0.09, 0.7, 0.09, 0.02), x * 0.56, 0.35, z * 0.22));
    // A board with hooks: two are free, and a scarf has stayed.
    bench.add("gloss", put(board(1.5, 0.16, 0.05, 0.02), 0, 1.95, -0.28), "#fff0d8").add("wood", put(board(0.09, 2, 0.07, 0.02), -0.62, 1, -0.32)).add("wood", put(board(0.09, 2, 0.07, 0.02), 0.62, 1, -0.32));
    for (const x of [-0.45, 0, 0.45]) bench.add("gloss", put(turned(0.022, 0.03, 0.12, 12, 0.006), x, 1.93, -0.2, { tilt: Math.PI / 2 }), "#e2604e");
    bench.add("gloss", put(board(0.86, 0.5, 0.42, 0.07), 0, 1.02, 0), "#8b6bc4").add("gloss", put(turned(0.05, 0.06, 0.24, 14, 0.015), 0.32, 1.36, -0.08), "#fff0d8").add("gloss", put(turned(0.03, 0.03, 0.09, 12, 0.008), -0.3, 1.02, 0.22, { tilt: Math.PI / 2 }), "#fff0d8").add("gloss", put(turned(0.03, 0.03, 0.09, 12, 0.008), 0.08, 1.02, 0.22, { tilt: Math.PI / 2 }), "#fff0d8");
    const wheel = (radius: number, teeth: number, color: string) => {
      const gear = new Workbench(`gear ${teeth}`).add("gloss", put(turned(radius, radius, 0.05, 26, 0.012), 0, 0, 0, { tilt: Math.PI / 2 }), color).add("gloss", put(turned(radius * 0.35, radius * 0.35, 0.07, 18, 0.01), 0, 0, 0, { tilt: Math.PI / 2 }), "#fff0d8");
      for (let i = 0; i < teeth; i++) gear.add("gloss", put(board(0.05, 0.06, 0.05, 0.012), 0, radius + 0.015, 0).rotateZ((i / teeth) * Math.PI * 2), color);
      return gear.glue();
    };
    const puff = new Workbench("puff of a machine").add("felt", ball(0.09, 0, 0, 0, [1.1, 0.85, 1]), "#ffffff").add("felt", ball(0.06, 0.08, 0.04, 0), "#ffffff");
    const [shop, large, small, steam] = await Promise.all([bench.glue(), wheel(0.2, 12, "#ffc83d"), wheel(0.13, 8, "#5fa364"), puff.glue()]);
    return { shop, large, small, steam };
  },
  pose: (stage, { shop, large, small, steam }, time) => {
    const { side } = stage;
    const x = side * 0.42;
    lay(shop, [x, 0, -0.62]);
    lay(large, [x - 0.3, 1.02, -0.36], { lean: time * 1.4 });
    lay(small, [x + 0.08, 1.02, -0.36], { lean: -time * 2.1 + 0.2 });
    const breath = (time % 1.6) / 1.6;
    lay(steam, [x + 0.34 + breath * 0.1, 1.55 + breath * 0.45, -0.7], {}, Math.sin(breath * Math.PI) * 1.2);
    // One behind another, out past whoever comes by, each on the points of their feet.
    const gone = (time % LEAVING) / LEAVING;
    for (const [i, [color, wood]] of ([[COATS.teal, HONEY_WOOD], [COATS.red, CREAM_WOOD], [COATS.blue, BROWN_WOOD]] as const).entries()) {
      const step = Math.abs(Math.sin((time / TIPTOE + i * 0.35) * Math.PI));
      const along = 0.6 - i * 0.3 + gone * 0.4;
      const looksRound = i === 2 ? Math.sin(smoothstep(0.3, 0.6, gone) * Math.PI) : 0;
      const isIn = smoothstep(0, 0.06, gone) * (1 - smoothstep(0.94, 1, gone));
      stage.person({ x: -side * (0.42 - i * 0.54), y: step * 0.07, z: along, size: Math.max(0.01, 1.05 * isIn), turn: -side * 0.75, tilt: 0.1, stretch: 0.05 + step * 0.05, looks: side * looksRound * 1.2, color, wood, arms: [{ out: 0.75 + step * 0.2, fore: 0.25 }, { out: 0.75 + step * 0.2, fore: 0.25 }] });
    }
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 0.4, 1.6)) audio.tock(0, 0.2);
  },
});

const PAYS = 4.6;
/** The jar that belonged to everybody, ten years on. What is left in it pays for locks. */
export const leftOverCoins = scene({
  still: 1.7,
  looksAt: 1,
  make: async () => {
    const web = new Workbench("dust on an old jar").add("felt", ball(0.36, 0, 1.5, 0, [1.25, 0.14, 1.25], 18), "#cfc6d8").add("felt", ball(0.13, -0.42, 0.03, 0.5, [1.6, 0.35, 1], 10), "#cfc6d8").add("felt", ball(0.1, 0.4, 0.03, 0.55, [1.6, 0.35, 1], 10), "#cfc6d8");
    const tools = new Workbench("tools of a locksmith").add("gloss", put(board(0.5, 0.26, 0.26, 0.03), 0, 0.13, 0), "#e2604e").add("gloss", cutTorus(0.12, 0.024, Math.PI).translate(0, 0.26, 0), "#5a3f63");
    // A key as large as an arm.
    tools.add("gloss", cutTorus(0.075, 0.026, Math.PI * 2).translate(-0.12, 0.56, 0), "#ffc83d").add("gloss", put(board(0.035, 0.34, 0.03, 0.01), -0.12, 0.34, 0), "#ffc83d");
    const [{ glass, coins }, dust, box, lock, paid] = await Promise.all([coinJar("LEFT OVER"), web.glue(), tools.glue(), padlock("#ffc83d"), coin("plain", 0.13)]);
    return { glass, coins, dust, box, lock, paid };
  },
  pose: (stage, { glass, coins, dust, box, lock, paid }, time) => {
    const { side } = stage;
    const jar: At = [side * 0.42, 0, -0.35];
    lay(glass, jar);
    lay(dust, jar);
    lay(coins, jar);
    coins.scale.y = 0.42;
    lay(box, [-side * 0.08, 0, 0.72], { turn: side * 0.3 }, 0.9);
    const part = time % PAYS;
    const gives = smoothstep(0.7, 1.4, part), takes = smoothstep(1.6, 2.3, part), again = smoothstep(PAYS - 0.4, PAYS, part);
    const keeper: Person = { x: -side * 0.32, z: -0.42, size: 1.2, turn: side * (1.4 - gives * 1.2), nods: 0.12 * gives, color: COATS.lilac, wood: PALE_WOOD, arms: [{ fore: 1.2, out: -0.15 }, { fore: 1.2, out: -0.15 }] };
    const smith: Person = { x: -side * 0.6, z: 0.55, size: 1.3, turn: side * (2.5 - takes * 1.7), looks: side * 0.2, nods: 0.16, color: COATS.green, wood: BROWN_WOOD, arms: [{ fore: 1.2, out: -0.1 }, { fore: 1.2, out: -0.1 }] };
    for (const person of [keeper, smith]) stage.person(person);
    const [from, to] = [new THREE.Object3D(), new THREE.Object3D()];
    stage.pin(from, keeper, [0, 0.52, 0.32]);
    stage.pin(to, smith, [side * 0.1, 0.56, 0.32]);
    lay(paid, between(from.position.toArray(), to.position.toArray(), smoothstep(1.3, 1.7, part), 0.12), { turn: side * 0.2 }, smoothstep(0, 0.3, part) * (1 - again));
    // And the lock is there for whoever comes next.
    stage.pin(lock, smith, [-side * 0.16, 0.36, 0.33], { size: 0.85 });
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1.7, PAYS)) audio.plate();
  },
});

/** It stands on y = 0, and is carried by its bow. */
async function lantern(): Promise<{ body: THREE.Group; flame: Glow }> {
  const body = new Workbench("lantern of a neighbour").add("gloss", put(turned(0.12, 0.13, 0.05, 20, 0.015), 0, 0.025, 0), "#e2604e").add("gloss", put(turned(0.05, 0.12, 0.08, 20, 0.015), 0, 0.33, 0), "#e2604e").add("gloss", cutTorus(0.09, 0.012, Math.PI).translate(0, 0.36, 0), "#5a3f63");
  for (let i = 0; i < 4; i++) body.add("gloss", put(board(0.016, 0.26, 0.016, 0.004), 0.1, 0.17, 0).rotateY((i * Math.PI) / 2 + 0.78), "#e2604e");
  const flame = glowing(new THREE.SphereGeometry(0.075, 14, 10).scale(1, 1.3, 1).translate(0, 0.17, 0), "#ffe08a");
  const group = await body.glue();
  return { body: group.add(flame), flame };
}
const CHANGES = 6;
/** The old lock comes off, the new one goes on, and she gets a lamp of her own for the next door. */
export const newLockAndALamp = scene({
  still: 4.4,
  looksAt: 1.1,
  make: async () => {
    const [{ front, door, window }, old, fresh, first, second] = await Promise.all([yellowDoor(), padlock("#a08f9a"), padlock("#5fd08a"), lantern(), lantern()]);
    front.add(door, window);
    return { front, window, old, fresh, mine: first.body, light: first.flame, hers: second.body, other: second.flame };
  },
  pose: (stage, { front, window, old, fresh, mine, light, hers, other }, time) => {
    const { side } = stage;
    lay(front, [side * 0.1, 0, -0.95]);
    for (const [glow, level] of [[window, 1], [light, 1.6], [other, 1.6]] as const) shine(glow, level);
    const part = time % CHANGES;
    const off = smoothstep(0.5, 1, part), on = smoothstep(1.2, 1.9, part), gives = smoothstep(2.8, 3.7, part), again = smoothstep(CHANGES - 0.4, CHANGES, part);
    const hasp: At = [side * 0.1 + HOUSE.door.x + HOUSE.door.wide / 2 - 0.08, 0.86, -0.5];
    const helper: Person = { x: hasp[0] - 0.46, z: 0, size: 1.3, turn: 2.3 - gives * 1.2, tilt: (1 - gives) * 0.05, nods: 0.1, color: COATS.teal, wood: HONEY_WOOD, arms: [{ fore: 1.35, out: 0.05 }, { fore: 1.35 - gives * 0.1, out: 0.05 }] };
    const owner: Person = { x: hasp[0] + 0.56, z: 0.12, size: 1.25, turn: -0.95 - gives * 0.2, looks: 0.1 - (1 - gives) * 0.6, nods: 0.05 + gives * 0.1, stretch: Math.sin(smoothstep(3.7, 4.3, part) * Math.PI) * 0.09, color: COATS.pink, wood: CREAM_WOOD, arms: [{ fore: 0.4 + gives * 0.7, out: 0.05 }, { fore: 0.4 + gives * 0.7, out: 0.05 }] };
    for (const person of [helper, owner]) stage.person(person);
    lay(old, between(hasp, [hasp[0] - 0.1, 0.12, -0.1], off), { lean: off * 1.4 }, 1 - again);
    const hand: At = [hasp[0] - 0.18, 0.86, -0.3];
    lay(fresh, between(hand, hasp, on), {}, 1.15 * smoothstep(0.9, 1.1, part) * (1 - again));
    lay(mine, [hasp[0] - 0.05, 0, 0.55]);
    const [from, to] = [new THREE.Object3D(), new THREE.Object3D()];
    stage.pin(from, helper, [0, 0.4, 0.36]);
    stage.pin(to, owner, [0.02, 0.32, 0.36]);
    lay(hers, between(from.position.toArray(), to.position.toArray(), gives, 0.1), {}, smoothstep(2.1, 2.5, part) * (1 - again));
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1.9, CHANGES)) audio.tock(2, 0.5);
  },
});
