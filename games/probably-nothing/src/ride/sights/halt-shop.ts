import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { type Person, springs } from "../rooms/people.ts";
import { loadToyModel } from "../../world/toys.ts";
import { board, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { counter, HATCH, shutter } from "./counter.ts";
import { longArm } from "./long-arm.ts";
import { type At, BROWN_WOOD, COATS, CREAM_WOOD, lay, PALE_WOOD, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound, sway } from "./sight.ts";

// Two shops that looked after things for people. Nobody in here is a real person, and nothing in here is funny about who lost something.

const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
const heap = (bench: Workbench, x: number, y: number, z: number, radius: number, [wide, high, deep]: At = [1, 0.5, 1]) => bench.add("felt", ball(radius, x, y, z, [wide, high, deep], 16), "#f8fbff");

const FLAKES = { count: 24, falls: 3.4, high: 2.8 };
/** February 2014: snow, a shut door, and somebody who has come a long way to ask. */
export const signInTheSnow = scene({
  still: 1.2,
  make: async () => {
    const snow = new Workbench("snow before a shut shop");
    for (const [x, z, radius] of [[-0.8, 0.35, 0.36], [0.78, 0.42, 0.42], [0.2, 0.34, 0.3], [-0.35, 0.5, 0.2]] as const) heap(snow, x, 0.05, z, radius);
    // On the awning, and hanging over its edge.
    for (let i = 0; i < 6; i++) heap(snow, -0.75 + i * 0.3, 2.03 - (i % 2) * 0.02, 0.36, 0.2, [1.1, 0.42, 1.25]);
    heap(snow, 0, 0.97, 0.36, 0.25, [2, 0.2, 0.6]);
    const card = new Workbench("cardboard sign").add("wood", put(turned(0.028, 0.028, 1.05, 10, 0.008), 0, 0.25, 0)).add("card", put(board(0.66, 0.6, 0.035, 0.01), 0, 1.05, 0.02));
    const cap = heap(new Workbench("snow on a head"), 0, 0.4, 0, 0.17, [1.15, 0.5, 1.1]);
    const [shop, shut, drifts, sign, onHead, flake] = await Promise.all([counter({ wall: "#8f9bbd", trim: "#6d7aa6" }), shutter("#c4cbe0"), snow.glue(), card.glue(), cap.glue(), new Workbench("snowflake").add("felt", ball(0.042, 0, 0, 0, [1, 1, 1], 8), "#ffffff").glue()]);
    const { mesh } = new Label([{ text: "?", size: 470, font: FONTS.hand, weight: 400 }], 0.58, 0.52, { background: "#e3bf8c", ink: "#4a2f2a" }, 0.2);
    mesh.position.set(0, 1.05, 0.042);
    sign.add(mesh);
    shut.position.set(0, HATCH.hole.bottom + HATCH.hole.high, 0.2);
    shop.add(shut, drifts);
    const { geometry, material } = flake.children[0] as THREE.Mesh;
    const flakes = new THREE.InstancedMesh(geometry, material, FLAKES.count);
    flakes.frustumCulled = false;
    return { shop, sign, onHead, flakes };
  },
  pose: (stage, { shop, sign, onHead, flakes }, time) => {
    const { side } = stage;
    lay(shop, [side * 0.12, 0, -0.75]);
    const lifts = sway(time, 3.2);
    const cold = Math.sin(time * 27) * 0.012;
    const man: Person = { x: -side * 0.18, z: 0.38, size: 1.3, turn: -side * 0.12, lean: cold, color: COATS.navy, wood: BROWN_WOOD, looks: -side * 0.2, nods: 0.1, arms: [{ fore: 0.95, out: -0.3 }, { fore: 0.95, out: -0.3 }] };
    stage.person(man);
    stage.pin(sign, man, [side * 0.06, 0.3 + lifts * 0.09, 0.27], { size: 0.86, lean: side * 0.04 + cold });
    stage.pin(onHead, man, [0, 0.52, 0], { size: 1.05 });
    const at = new THREE.Matrix4();
    for (let i = 0; i < FLAKES.count; i++) {
      const part = (time / FLAKES.falls + i * 0.618) % 1;
      const [across, deep] = [((i * 0.377) % 1) * 2 - 1, ((i * 0.713) % 1) * 2 - 0.8];
      flakes.setMatrixAt(i, at.makeTranslation(across * 1.25 + Math.sin(part * 7 + i) * 0.08, FLAKES.high * (1 - part), deep));
    }
    flakes.instanceMatrix.needsUpdate = true;
  },
});

async function duck(size: number): Promise<THREE.Group> {
  const { parts } = await loadToyModel("rubber_duck_toy");
  const inner = new THREE.Group();
  for (const { geometry, material } of parts) inner.add(new THREE.Mesh(geometry, material));
  inner.scale.setScalar(size);
  return new THREE.Group().add(inner);
}
/** With a bite out of each end, and a duck's number on it. */
function ticket(isWorn: boolean): THREE.Group {
  const paper = isWorn ? { background: "#f0dcd6", ink: "#8d7480", border: "#d3b3b0" } : { background: "#ffd0da", ink: "#5a2f4a", border: "#e0566f" };
  const { mesh } = new Label([{ text: "1 DUCK", size: 118 }], 0.42, 0.22, paper, 0.25);
  (mesh.material as THREE.Material).side = THREE.DoubleSide;
  return new THREE.Group().add(mesh);
}
const DUCK_SIZE = 2.1;
const SHELF = HATCH.hole.bottom + 0.01;
const MINDS = 5.4;
/** Years later, a bright new counter. Somebody hands over a duck, and gets a ticket for it. */
export const duckForATicket = scene({
  still: 4,
  looksAt: 1.3,
  make: async () => {
    const [shop, bird] = await Promise.all([counter({ wall: "#ffd66e", trim: "#e2604e", sign: "WE MIND YOUR DUCK" }), duck(DUCK_SIZE)]);
    return { shop, bird, paper: ticket(false) };
  },
  pose: (stage, { shop, bird, paper }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    const part = time % MINDS;
    const over = smoothstep(1.1, 1.9, part), away = smoothstep(2.1, 2.5, part), comes = smoothstep(2.5, 3.2, part), again = smoothstep(MINDS - 0.35, MINDS, part);
    const keeper: Person = { x: -side * 0.12, y: 0.72, z: -0.44, size: 0.95, turn: side * 0.1, tilt: 0.1 * over * (1 - away), looks: side * 0.45 * (1 - away * 0.4), nods: 0.12, color: COATS.red, wood: CREAM_WOOD, arms: [{ fore: 0.9 + over * 0.4 }, { fore: 0.9 + comes * 0.4 }] };
    const hands = 1.25 - over * 0.25;
    const guest: Person = { x: side * 0.7, z: 0.24, size: 1.25, turn: -side * 1.9, tilt: 0.07 * over * (1 - comes), looks: side * 0.45 * comes, nods: 0.16 * comes, color: COATS.blue, wood: PALE_WOOD, arms: [{ fore: hands, out: -0.1 }, { fore: hands, out: -0.1 }] };
    for (const person of [keeper, guest]) stage.person(person);
    const [held, shelf]: [At, At] = [[side * 0.4, 0.78, 0.1], [side * 0.02, SHELF, -0.27]];
    lay(bird, between(between(held, shelf, over, 0.16), [-side * 0.38, SHELF, -0.46], away), { turn: -side * (0.9 - over * 0.8) }, 1 - again);
    lay(paper, between([side * 0.02, SHELF + 0.2, -0.3], [side * 0.32, 0.98, 0.3], comes, 0.22), { turn: -side * 0.1, lean: -side * 0.12 }, comes > 0 ? 1.15 * (1 - again) : 0);
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1.9, MINDS)) audio.squeak();
  },
});

const CASE_COLORS = ["#ee8a7a", "#7fb8dc", "#8fd0bd", "#f2b93c"] as const;
/** It stands on y = 0 and is seen from its broad side. */
function suitcase(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`suitcase ${color}`).add("gloss", put(board(0.62, 0.44, 0.2, 0.05), 0, 0.24, 0), color);
  for (const x of [-0.19, 0.19]) bench.add("gloss", put(board(0.06, 0.455, 0.215, 0.015), x, 0.24, 0), "#fff0d8");
  return bench.add("gloss", cutTorus(0.09, 0.022, Math.PI).translate(0, 0.46, 0), "#5a3f63").glue();
}
/** Seconds: the first leaves, the next, how long each takes, and when it shuts on the last. */
const CASES = { first: 0.9, next: 0.95, takes: 0.8, shuts: 4.15 };
const LANDS: readonly At[] = [[0.62, 0, 0.32], [-0.1, 0, 0.44], [-0.72, 0, 0.3]];
/** Everything goes out by one hatch, until it shuts in the middle of a suitcase. It stays like that. */
export const theHatchShuts = scene({
  still: 5,
  looksAt: 1.1,
  make: async () => {
    const [shop, shut, first, second, third, last] = await Promise.all([counter({ wall: "#e9d6b4", trim: "#7d8fc4", sign: "MONEY OUT" }), shutter("#7d8fc4"), ...CASE_COLORS.map(suitcase)]);
    return { shop, shut, first: first!, second: second!, third: third!, last: last! };
  },
  pose: (stage, { shop, shut, first, second, third, last }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    const start: At = [0, SHELF, -0.55];
    for (const [i, one] of [first, second, third].entries()) {
      const share = clamp((time - CASES.first - i * CASES.next) / CASES.takes, 0, 1);
      const [x, y, z] = LANDS[i]!;
      const lands = Math.exp(-Math.max(0, time - CASES.first - i * CASES.next - CASES.takes) * 6) * (share === 1 ? 1 : 0);
      lay(one, share < 0.35 ? between(start, [0, SHELF, -0.12], share / 0.35) : between([0, SHELF, -0.12], [side * x, y, z], (share - 0.35) / 0.65, 0.3), { turn: side * (0.1 - i * 0.16) * share, lean: (1 - share) * share * 1.4 }, share > 0 ? 1 : 0);
      one.scale.y *= 1 - lands * 0.18;
    }
    const comes = clamp((time - CASES.first - 3 * CASES.next) / 0.6, 0, 1);
    const caught = Math.max(0, time - CASES.shuts);
    const wriggles = caught > 0 ? Math.sin(caught * 22) * 0.05 * smoothstep(0.86, 1, Math.cos(caught * 2.1)) : 0;
    lay(last, between(start, [0, SHELF, -0.3], comes), { turn: side * 0.12, lean: wriggles }, comes > 0 ? 1 : 0);
    lay(shut, [0, HATCH.hole.bottom + HATCH.hole.high, -0.42]);
    // It comes to rest on what is in the way.
    const open = 0.09, closed = 0.46;
    shut.scale.y = open + (closed - open) * springs(clamp(caught / 0.45 + (caught > 0 ? 0.3 : 0), 0, 1));
  },
  sounds: (audio, before, time) => {
    if (before < CASES.shuts && time >= CASES.shuts) audio.creak(0.8);
  },
});

const RETURNS = 5;
/** The same man, years older, and the same ticket, worn soft. A hand gives him his duck. Behind him somebody still waits. */
export const theDuckComesBack = scene({
  still: 3.6,
  looksAt: 1.2,
  make: async () => {
    const beard = new Workbench("white beard").add("felt", ball(0.15, 0, 0.09, 0.17, [1.1, 0.95, 0.6], 14), "#fbfbff");
    for (const x of [-1, 1]) beard.add("felt", ball(0.06, x * 0.21, 0.24, 0.02, [0.7, 1.3, 1.2], 10), "#fbfbff");
    beard.add("felt", plain(new THREE.SphereGeometry(0.275, 18, 8, 0, Math.PI * 2, 0, Math.PI * 0.42)).rotateX(-0.75).translate(0, 0.2, -0.01), "#fbfbff");
    const seat = new Workbench("box to sit on").add("wood", put(board(0.5, 0.3, 0.42, 0.03), 0, 0.15, 0));
    const [shop, arm, bird, chin, box] = await Promise.all([counter({ wall: "#f0dfb8", trim: "#c79a90" }), longArm("#8fb0c8", "#fff0d8"), duck(DUCK_SIZE), beard.glue(), seat.glue()]);
    return { shop, arm, bird, chin, box, worn: ticket(true), waiting: ticket(true) };
  },
  pose: (stage, { shop, arm, bird, chin, box, worn, waiting }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    const part = time % RETURNS;
    const gives = smoothstep(0.3, 0.9, part), reaches = smoothstep(1.3, 2.3, part), taken = smoothstep(2.3, 2.8, part), again = smoothstep(RETURNS - 0.4, RETURNS, part);
    const glad = taken * (1 - again);
    const old: Person = { x: -side * 0.2, z: 0.62, size: 1.25, turn: -side * (0.15 + glad * 0.2) + side * 2.3 * (1 - taken) * (1 - again), lean: glad * Math.sin(time * 5) * 0.05, nods: 0.2 * glad, color: COATS.blue, wood: PALE_WOOD, arms: [{ fore: 1.15, out: -glad * 0.45 }, { fore: 1.15, out: -glad * 0.45 }] };
    stage.person(old);
    stage.pin(chin, old, [0, 0.52, 0], { turn: 0 });
    const from: At = [side * 0.25, 1.05, -0.95];
    const palm = between(from, [side * 0.05, 1.02, 0.06], reaches * (1 - glad));
    lay(arm, palm);
    arm.visible = reaches * (1 - glad) > 0.02;
    const hug = new THREE.Object3D();
    stage.pin(hug, old, [0, 0.3, 0.34]);
    lay(bird, between([palm[0], palm[1] + 0.02, palm[2]], hug.position.toArray(), taken), { turn: old.turn! * taken }, reaches * (1 - again));
    lay(worn, between([-side * 0.1, 0.95, 0.2], [side * 0.1, SHELF + 0.1, -0.4], gives), { tilt: -0.5, lean: 0.12 }, 1 - smoothstep(0.85, 1, gives) + again);
    const sitter: Person = { x: side * 0.72, y: 0.28, z: 0.42, size: 1.0, turn: -side * 0.5, looks: -side * 0.5 * glad, nods: 0.22 * (1 - glad), color: COATS.green, wood: BROWN_WOOD, arms: [{ fore: 0.9, out: -0.25 }, { fore: 0.9, out: -0.25 }] };
    lay(box, [side * 0.72, 0, 0.36], { turn: -side * 0.5 });
    stage.person(sitter);
    stage.pin(waiting, sitter, [0, 0.33, 0.33], { tilt: -0.35, size: 0.8 });
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 2.6, RETURNS)) audio.squeak();
  },
});
