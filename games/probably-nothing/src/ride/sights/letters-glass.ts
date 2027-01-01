import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import type { Person } from "../rooms/people.ts";
import { board, cord, glassMaterial, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { counter, HATCH } from "./counter.ts";
import { passes } from "./laps.ts";
import { type At, between, DUCKS, lay, onPinned, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { sway } from "./sight.ts";

// July 2023: everybody can read what everybody is paid, and now somebody wants to know whose it is.


const BOX = { wide: 0.62, high: 0.46, deep: 0.34, y: 1.02 };
/** A letterbox on its post, all of glass, and the letter in it. */
async function glassBox(color: string, words: string): Promise<THREE.Group> {
  const { wide, high, deep, y } = BOX;
  const bench = new Workbench(`letterbox ${color}`).add("wood", put(turned(0.05, 0.06, y, 14, 0.01), 0, y / 2, 0)).add("wood", put(turned(0.17, 0.2, 0.06, 20, 0.02), 0, 0.03, 0)).add("gloss", put(board(wide + 0.06, 0.06, deep + 0.06, 0.02), 0, y, 0), color);
  // The edges of the glass, and a round roof.
  for (const x of [-1, 1]) for (const z of [-1, 1]) bench.add("gloss", put(board(0.035, high, 0.035, 0.012), (x * wide) / 2, y + high / 2, (z * deep) / 2), color);
  for (const z of [-1, 1]) bench.add("gloss", cutTorus(wide / 2, 0.02, Math.PI).translate(0, y + high, (z * deep) / 2), color);
  bench.add("gloss", put(board(0.05, 0.3, 0.02, 0.008), wide / 2 + 0.05, y + high * 0.8, 0), "#e2604e").add("gloss", put(board(0.03, 0.12, 0.13, 0.01), wide / 2 + 0.05, y + high * 0.8 + 0.12, 0.07), "#e2604e");
  const group = await bench.glue();
  const glass = new THREE.Mesh(new THREE.BoxGeometry(wide, high, deep).translate(0, y + high / 2, 0), glassMaterial());
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(wide / 2, wide / 2, deep, 24, 1, true, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(0, y + high, 0), glassMaterial());
  const { mesh } = new Label(words.split("/").map((text, i) => ({ text, size: i ? 150 : 74, font: FONTS.hand, weight: 400 })), 0.44, 0.32, { background: "#fffdf4", ink: "#4a3a6a", border: color }, 0.3);
  mesh.position.set(0, y + 0.19, deep / 2 - 0.07);
  mesh.rotation.x = -0.12;
  return group.add(glass, roof, mesh);
}
const NODS = 3.6;
/** Letterboxes of glass, and a neighbour who reads what somebody was paid, and nods. */
export const glassLetterboxes = scene({
  still: 2.2,
  looksAt: 1.3,
  make: async () => {
    // No glass in it: one sees the eye. Its handle ends at the origin.
    const magnifier = new Workbench("magnifier").add("gloss", put(plain(new THREE.TorusGeometry(0.2, 0.034, 9, 32)), 0, 0.46, 0), "#e2604e").add("gloss", put(turned(0.04, 0.046, 0.3, 14, 0.012), 0, 0.09, 0), "#4a82bd");
    const [mine, theirs, lens] = await Promise.all([glassBox("#e2604e", "WAGES/$ 212"), glassBox("#4a82bd", "FROM/MUM"), magnifier.glue()]);
    return { mine, theirs, lens };
  },
  pose: (stage, { mine, theirs, lens }, time) => {
    const { side } = stage;
    lay(mine, [-side * 0.4, 0, 0.12], { turn: -side * 0.05 }, 1.1);
    lay(theirs, [side * 0.42, 0, -0.62], { turn: -side * 0.15 }, 1.1);
    const { part } = stage.lap(time, NODS);
    const bends = smoothstep(0.2, 0.9, part) * (1 - smoothstep(3.1, 3.5, part));
    const nods = part > 1.5 && part < 2.7 ? Math.sin((part - 1.5) * Math.PI * 3.33) ** 2 : 0;
    const reader: Person = { x: side * 0.52, z: 0.34, size: 1.42, turn: -side * 1.25, tilt: 0.05 + bends * 0.16, looks: 0.1 * side, nods: 0.05 + nods * 0.3, arms: [{ fore: 0.5 + bends * 0.4, out: 0.1 }, { fore: 0.5 + bends * 0.4, out: 0.1 }], color: DUCKS.newcomer };
    stage.person(reader);
    // Turned a little to whoever comes by, or they see it from its edge.
    stage.hold(lens, reader, side < 0 ? 0 : 1, { turn: 0.8 * side }, [0, 0, 0.03]);
  },
});

/** Where the handles of binoculars end that somebody holds, without its side. No wing gets up to the eyes. */
const HANDLE: At = [0.2, -0.29, -0.18];
/** On a stand, or before two eyes, and then on handles. They look along +z, and their middle is at the origin. */
export function binoculars({ hasHandles = false } = {}): Promise<THREE.Group> {
  const bench = new Workbench(`binoculars${hasHandles ? " on handles" : ""}`);
  if (hasHandles) for (const side of [-1, 1]) bench.add("gloss", cord([[side * 0.13, -0.05, 0], [side * 0.17, -0.18, -0.06], [side * HANDLE[0], HANDLE[1], HANDLE[2]]], 0.026, 10), "#f2b93c");
  for (const side of [-1, 1]) {
    bench.add("gloss", put(turned(0.105, 0.075, 0.3, 24, 0.012), side * 0.115, 0, 0.05, { tilt: Math.PI / 2 }), "#3f4668").add("gloss", put(turned(0.115, 0.115, 0.05, 24, 0.015), side * 0.115, 0, 0.2, { tilt: Math.PI / 2 }), "#f2b93c");
    bench.add("gloss", put(turned(0.085, 0.085, 0.02, 22, 0.005), side * 0.115, 0, 0.222, { tilt: Math.PI / 2 }), "#a9e3f2").add("gloss", ball(0.024, side * 0.115 - 0.03, 0.035, 0.232, [1, 1, 0.4], 10), "#ffffff");
    bench.add("gloss", put(turned(0.06, 0.06, 0.06, 18, 0.015), side * 0.115, 0, -0.13, { tilt: Math.PI / 2 }), "#2a2c44");
  }
  return bench.add("gloss", put(board(0.14, 0.06, 0.12, 0.02), 0, 0.02, 0), "#f2b93c").glue();
}
const PAYS = 4.6;
/** Where a sweet lies on a wing, for a duck a metre tall, without its side. */
const GETS: At = [0.3, 0.38, 0.42];
/** A shop that pays for names, in sweets. Somebody has come with binoculars. */
export const aSweetPerName = scene({
  still: 2.9,
  looksAt: 1.3,
  touches: { shop: "the shopkeeper stands in the hatch" },
  make: async () => {
    const bowl = new Workbench("bowl of sweets").add("gloss", put(turned(0.25, 0.13, 0.17, 26, 0.03), 0, 0.09, 0), "#8fd6dc");
    for (let i = 0; i < 16; i++) bowl.add("gloss", ball(0.062, Math.sin(i * 2.4) * 0.05 * Math.sqrt(i), 0.23 - i * 0.004, Math.cos(i * 2.4) * 0.05 * Math.sqrt(i), [1, 1, 1], 12), ["#e2604e", "#f2b93c", "#5fa364", "#f0909c"][i % 4]!);
    const sweet = new Workbench("wrapped sweet").add("gloss", ball(0.09, 0, 0, 0, [1.1, 1, 1], 16), "#e2604e");
    for (const side of [-1, 1]) sweet.add("gloss", put(new THREE.ConeGeometry(0.075, 0.1, 12).toNonIndexed(), side * 0.135, 0, 0, { lean: side * (Math.PI / 2) }), "#ffd0da");
    const [shop, sweets, paid, glasses] = await Promise.all([counter({ wall: "#b9a3dd", trim: "#7a5a92", sign: "A SWEET PER NAME" }), bowl.glue(), sweet.glue(), binoculars({ hasHandles: true })]);
    return { shop, sweets, paid, glasses };
  },
  pose: (stage, { shop, sweets, paid, glasses }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    lay(sweets, [-side * 0.37, HATCH.hole.bottom + 0.01, -0.28], {}, 1.15);
    const { part } = stage.lap(time, PAYS);
    // They spy over the line, and then turn round for what they get.
    const spies = 1 - smoothstep(1.5, 1.9, part) * (1 - smoothstep(3.9, 4.4, part));
    const reaches = smoothstep(1.8, 2.4, part) * (1 - smoothstep(2.9, 3.4, part));
    const has = smoothstep(2.5, 2.8, part);
    const [held, heldSo] = [[0, 0.5 + spies * 0.23, 0.58 - spies * 0.08], { tilt: (1 - spies) * 0.4, size: 0.95 }] as const;
    // One wing lets go of them for what it gets.
    const opens = smoothstep(2, 2.4, part) * (1 - smoothstep(3.7, 4, part));
    const holds = (hand: -1 | 1) => {
      const to = onPinned([hand * HANDLE[0], HANDLE[1], HANDLE[2]], held, heldSo);
      return { to: hand === -side ? between(to, [hand * GETS[0], GETS[1] - 0.02, GETS[2] - 0.08], opens) : to };
    };
    const spy: Person = { x: side * 0.5, z: 0.36, size: 1.3, turn: -side * (0.35 + (1 - spies) * 1.35) + Math.sin(time * 1.6) * 0.16 * spies, nods: 0.18 * (1 - spies), isBusy: spies > 0.5, color: DUCKS.hodler, arms: [holds(-1), holds(1)] };
    stage.person(spy);
    stage.pin(glasses, spy, held, heldSo);
    const reach = { fore: 0.9 + reaches * 0.75, out: 0.05 };
    stage.person({ x: side * 0.12, y: 0.68, z: -0.6, size: 1, tilt: reaches * 0.12, looks: side * 0.3 * reaches, nods: 0.08, color: DUCKS.bull, arms: [reach, reach] });
    const palm = between([side * 0.02, HATCH.hole.bottom + 0.1, -0.1], [side * 0.12, 1.16, 0], reaches);
    const hand = new THREE.Object3D();
    stage.pin(hand, spy, [-side * GETS[0], GETS[1], GETS[2]]);
    // It comes out from under the others in the bowl.
    const offered = between([-side * 0.37, HATCH.hole.bottom + 0.13, -0.28], [palm[0], palm[1] + 0.05, palm[2]], smoothstep(0.9, 1.8, part), 0.3);
    lay(paid, between(offered, hand.position.toArray(), has, 0.1), { turn: side * 0.5, lean: 0.3 });
    stage.fromBehind(paid, spy, 1 - clamp((part - 3.5) / 0.9, 0, 1));
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 2.7, { every: PAYS, seed })) audio.pop(1.4, 0.4);
  },
});

/** Seconds at which it has found whoever comes by, and from then on it looks only at them. */
const FOUND = 3.4;
/** Nobody is behind them. They look along the wall, and then they turn round by themselves. */
export const theyLookAtUs = scene({
  still: 5,
  looksAt: 1.5,
  make: async () => {
    const stand = new Workbench("stand for binoculars").add("gloss", put(turned(0.07, 0.07, 0.12, 18, 0.02), 0, 1.24, 0), "#f2b93c").add("gloss", put(turned(0.028, 0.04, 0.17, 14, 0.008), 0, 1.355, 0), "#f2b93c");
    for (let i = 0; i < 3; i++) stand.add("wood", put(turned(0.03, 0.04, 1.3, 12, 0.01), 0, -0.62, 0, { tilt: 0.3 }).rotateY((i * Math.PI * 2) / 3).translate(0, 1.24, 0));
    const [legs, glasses] = await Promise.all([stand.glue(), binoculars()]);
    return { legs, glasses };
  },
  pose: (stage, { legs, glasses }, time) => {
    const { side } = stage;
    lay(legs, [-side * 0.1, 0, 0.2], { turn: 0.3 }, 1.12);
    const seeks = side * 2.1 + Math.sin(time * 1.3) * 0.3;
    // In two goes, like somebody who has heard something.
    const turns = smoothstep(FOUND - 1.5, FOUND - 1.2, time) * 0.45 + smoothstep(FOUND - 0.35, FOUND, time) * 0.55;
    lay(glasses, [-side * 0.1, 1.62, 0.2], { turn: seeks * (1 - turns) + turns * side * -0.05, tilt: 0.02 + turns * 0.04 + sway(time, 2.5) * 0.015 }, 2.1);
  },
  sounds: (audio, before, time) => {
    if ((before < FOUND - 1.5 && time >= FOUND - 1.5) || (before < FOUND - 0.35 && time >= FOUND - 0.35)) audio.creak(0.5);
  },
});
