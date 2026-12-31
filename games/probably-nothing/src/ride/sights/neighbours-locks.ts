import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { Arm, Person } from "../rooms/people.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { type Glow, glowing, shine } from "./glow.ts";
import { coinJar } from "./jar.ts";
import { passes } from "./laps.ts";
import { type At, DUCKS, flies, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound, lasts, steps } from "./sight.ts";
import { HOUSE, yellowDoor } from "./yellow-door.ts";

// The evening on which the neighbours change each other's locks.

const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
/** Its middle is at the origin. */
export function padlock(color: string): Promise<THREE.Group> {
  return new Workbench(`padlock ${color}`).add("gloss", put(board(0.24, 0.2, 0.1, 0.035), 0, 0, 0), color).add("gloss", cutTorus(0.075, 0.023, Math.PI).translate(0, 0.1, 0), "#c9d3df").add("gloss", ball(0.03, 0, 0.01, 0.05), "#4a3a6a").add("gloss", put(board(0.02, 0.06, 0.012, 0.004), 0, -0.03, 0.052), "#4a3a6a").glue();
}
const TIPTOE = 1.1;
/** They get so far, and then the last one thinks it has heard something, and all of them are back where they were. */
const LEAVING = { every: 6.6, out: 5, back: 5.5, home: 6.4 };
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
    bench.add("gloss", put(board(0.86, 0.5, 0.42, 0.07), 0, 1.02, 0), "#8b6bc4").add("gloss", put(turned(0.03, 0.03, 0.09, 12, 0.008), -0.3, 1.02, 0.22, { tilt: Math.PI / 2 }), "#fff0d8").add("gloss", put(turned(0.03, 0.03, 0.09, 12, 0.008), 0.08, 1.02, 0.22, { tilt: Math.PI / 2 }), "#fff0d8");
    const wheel = (radius: number, teeth: number, color: string) => {
      const gear = new Workbench(`gear ${teeth}`).add("gloss", put(turned(radius, radius, 0.05, 26, 0.012), 0, 0, 0, { tilt: Math.PI / 2 }), color).add("gloss", put(turned(radius * 0.35, radius * 0.35, 0.07, 18, 0.01), 0, 0, 0, { tilt: Math.PI / 2 }), "#fff0d8");
      for (let i = 0; i < teeth; i++) gear.add("gloss", put(board(0.05, 0.06, 0.05, 0.012), 0, radius + 0.015, 0).rotateZ((i / teeth) * Math.PI * 2), color);
      return gear.glue();
    };
    const [shop, large, small] = await Promise.all([bench.glue(), wheel(0.2, 12, "#ffc83d"), wheel(0.13, 8, "#5fa364")]);
    const { mesh: sign } = new Label([{ text: "IT RUNS BY ITSELF", size: 100 }], 1.08, 0.23, { background: "#fff6df", ink: "#4a3a6a", border: "#e2604e" }, 0.25);
    sign.position.set(0, 2.08, -0.24);
    shop.add(sign);
    return { shop, large, small };
  },
  pose: (stage, { shop, large, small }, time) => {
    const { side } = stage;
    const x = side * 0.04;
    lay(shop, [x, 0, -0.62]);
    lay(large, [x - 0.3, 1.02, -0.36], { lean: time * 1.4 });
    lay(small, [x + 0.08, 1.02, -0.36], { lean: -time * 2.1 + 0.2 });
    // One behind another, out past whoever comes by, each on the points of their feet.
    const { part } = stage.lap(time, LEAVING.every);
    const gone = clamp(part / LEAVING.out, 0, 1);
    const isBack = smoothstep(LEAVING.back, LEAVING.home, part);
    for (const [i, color] of [DUCKS.coldStorage, DUCKS.bull, DUCKS.crab].entries()) {
      const step = Math.abs(Math.sin((time / TIPTOE + i * 0.35) * Math.PI));
      const along = 1.03 - i * 0.51 + gone * (1 - isBack) * 0.3;
      const looksRound = i === 2 ? Math.sin(smoothstep(0.3, 0.6, gone) * Math.PI) : 0;
      stage.person({ x: -side * (0.12 - i * 0.42), z: along, size: 0.88, turn: -side * 0.75, tilt: 0.1, stretch: 0.02 + step * 0.08, looks: side * looksRound * 1.2, color, arms: [{ out: 0.75 + step * 0.2, fore: 0.25 }, { out: 0.75 + step * 0.2, fore: 0.25 }] });
    }
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, TIPTOE, TIPTOE * 2)) audio.tock(0, 0.2);
  },
});

/** Something that one wing holds out, for a duck a metre tall, and how far behind it the end of that wing is. */
const GIVEN = { x: 0.19, y: 0.35, z: 0.41, behind: 0.07 };
const onHand = (hand: number): At => [hand * GIVEN.x, GIVEN.y, GIVEN.z];
const holdsOut = (hand: number): Arm => ({ to: [hand * GIVEN.x, GIVEN.y, GIVEN.z - GIVEN.behind] });
const PAYS = 4.6;
/** Seconds from and to: into the box of tools, and the next one out of the jar. */
const [INTO_THE_BOX, OUT_OF_THE_JAR] = [[2.7, 3.1], [3.85, 4.5]] as const;
const along = (part: number, [from, to]: readonly [number, number]): number => clamp((part - from) / (to - from), 0, 1);
/** The jar that belonged to everybody, ten years on. What is left in it pays for locks, and whoever carried it to safety hands it out. */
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
    const jar: At = [side * 0.3, 0, -0.08];
    for (const part of [glass, dust, coins]) lay(part, jar, {}, 0.71);
    coins.scale.y *= 0.42;
    lay(box, [side * 0.42, 0, 0.78], { turn: side * 0.3 }, 0.9);
    const { part } = stage.lap(time, PAYS);
    const gives = lasts(part, 0.7, 1.4, PAYS), takes = lasts(part, 1.6, 2.3, PAYS);
    const turnsBack = steps(along(part, [PAYS - 0.7, PAYS]));
    const keeper: Person = { x: -side * 0.5, y: turnsBack, z: -0.62, size: 1.2, turn: side * (1.2 - gives * 1.2), nods: 0.12 * gives, color: DUCKS.dog, arms: side < 0 ? [holdsOut(-1), { out: 0.1 }] : [{ out: 0.1 }, holdsOut(1)] };
    const smith: Person = { x: -side * 0.45, y: turnsBack, z: 0.6, size: 1.16, turn: side * (2.7 - takes * 2.2), looks: side * 0.2, nods: 0.16, color: DUCKS.shill, arms: [holdsOut(-1), holdsOut(1)] };
    stage.person(keeper);
    stage.person(smith);
    const [from, to] = [new THREE.Object3D(), new THREE.Object3D()];
    stage.pin(from, keeper, onHand(side));
    // Below the chin, or it is before two faces.
    stage.pin(to, smith, onHand(side));
    const inTheBox = along(part, INTO_THE_BOX);
    const isNext = part > OUT_OF_THE_JAR[0];
    if (isNext) {
      lay(paid, [jar[0], 0.18, jar[2]], { tilt: Math.PI / 2 });
      flies(paid, along(part, OUT_OF_THE_JAR), from.position.toArray(), { turn: side * 0.2 }, 0.95);
    } else {
      lay(paid, between(from.position.toArray(), to.position.toArray(), smoothstep(1.3, 1.7, part), 0.12), { turn: side * 0.2 });
      flies(paid, inTheBox, [side * 0.42, 0.08, 0.78], { turn: side * 0.3 }, 0.3);
    }
    paid.visible = isNext || inTheBox < 1;
    // And the lock is there for whoever comes next.
    stage.pin(lock, smith, onHand(-side), { size: 0.85 });
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 1.7, { every: PAYS, seed })) audio.plate();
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
/** Seconds from and to: what is taken out from behind somebody, and what is put away there. */
const [FRESH, LAMP, OLD_AWAY, LAMP_AWAY, FRESH_AWAY, OLD_AGAIN] = [[0.6, 1.05], [2.05, 2.5], [4.05, 4.5], [4.75, 5.2], [4.65, 5.1], [5.4, 5.9]] as const;
/** Where the bow of a lantern hangs on a wing, for a duck a metre tall, and how high it is over the lantern's foot. */
const LANTERN = { x: 0.31, y: 0.42, z: 0.36, bow: 0.45 };
const bowOf = (hand: number): At => [hand * LANTERN.x, LANTERN.y, LANTERN.z];
const hangsFrom = (size: number, hand: number): At => [hand * LANTERN.x, LANTERN.y - LANTERN.bow / size, LANTERN.z];
/** The old lock comes off, the new one goes on, and the owner gets a lamp too for the next door. */
export const newLockAndALamp = scene({
  still: 4.4,
  looksAt: 1.1,
  make: async () => {
    const [{ front, door, window }, old, fresh, first, second] = await Promise.all([yellowDoor(), padlock("#a08f9a"), padlock("#5fd08a"), lantern(), lantern()]);
    front.add(door, window);
    return { front, window, old, fresh, mine: first.body, light: first.flame, given: second.body, other: second.flame };
  },
  pose: (stage, { front, window, old, fresh, mine, light, given, other }, time) => {
    const { side } = stage;
    lay(front, [side * 0.1, 0, -0.95]);
    for (const [glow, level] of [[window, 1], [light, 1.6], [other, 1.6]] as const) shine(glow, level);
    const { part } = stage.lap(time, CHANGES);
    const off = smoothstep(0.5, 1, part), on = smoothstep(1.4, 1.9, part), turns = lasts(part, 2.3, 2.9, CHANGES), gives = lasts(part, 2.9, 3.7, CHANGES);
    const hasp: At = [side * 0.1 + HOUSE.door.x + HOUSE.door.wide / 2 - 0.08, 0.86, -0.5];
    const helper: Person = { x: hasp[0] - 0.46, y: steps(along(part, [CHANGES - 0.7, CHANGES])), z: 0, size: 1.3, turn: 2.3 - turns * 1.9, tilt: (1 - turns) * 0.05, nods: 0.1, color: DUCKS.hodler, arms: [{ fore: 1.35, out: 0.05 }, { fore: 1.7, out: 0.05, to: bowOf(1), reaches: smoothstep(1.9, 2.2, part) * (1 - smoothstep(3.2, 3.6, part)) }] };
    const owner: Person = { x: hasp[0] + 0.62, z: 0.12, size: 1.25, turn: -0.75, looks: 0.35 - (1 - gives) * 0.45, nods: 0.05 + gives * 0.1, stretch: Math.sin(smoothstep(3.7, 4.3, part) * Math.PI) * 0.09, color: DUCKS.newcomer, arms: [{ fore: 0.4, out: 0.05, to: bowOf(-1), reaches: gives }, { fore: 0.4 + gives * 0.35, out: 0.05 }] };
    for (const person of [helper, owner]) stage.person(person);
    const isOldAgain = part > OLD_AGAIN[0];
    lay(old, between(hasp, [hasp[0] + 0.1, 0.17, -0.4], isOldAgain ? 0 : off), { lean: isOldAgain ? 0 : off * 1.4 });
    stage.fromBehind(old, helper, isOldAgain ? along(part, OLD_AGAIN) : 1 - along(part, OLD_AWAY));
    const [wing, from, to] = [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()];
    stage.wasIn(wing, helper, 1);
    lay(fresh, between(wing.position.toArray(), hasp, on, 0.05), {}, 1.15);
    stage.fromBehind(fresh, helper, along(part, FRESH) - along(part, FRESH_AWAY));
    lay(mine, [hasp[0] - 0.05, 0, 0.55]);
    stage.pin(from, helper, hangsFrom(1.3, 1));
    stage.pin(to, owner, hangsFrom(1.25, -1));
    lay(given, between(from.position.toArray(), to.position.toArray(), gives, 0.16));
    if (part < LAMP_AWAY[0]) stage.fromBehind(given, helper, along(part, LAMP));
    else stage.fromBehind(given, owner, 1 - along(part, LAMP_AWAY));
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 1.9, { every: CHANGES, seed })) audio.tock(2, 0.5);
  },
});
