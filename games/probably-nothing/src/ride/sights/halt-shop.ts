import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { type Arm, type Person, springs } from "../rooms/people.ts";
import { HEAD, NECK } from "../../life/bodies.ts";
import { loadToyModel } from "../../world/toys.ts";
import { board, Label, plain, put, Workbench } from "../../world/workshop.ts";
import { counter, HATCH, shutter } from "./counter.ts";
import { passes } from "./laps.ts";
import { type At, DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { lasts } from "./sight.ts";

// Two shops that looked after things for people. Nobody in here is a real person, and nothing in here is funny about who lost something.

const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];
const heap = (bench: Workbench, x: number, y: number, z: number, radius: number, [wide, high, deep]: At = [1, 0.5, 1]) => bench.add("felt", ball(radius, x, y, z, [wide, high, deep], 16), "#f8fbff");

/** As thick as a finger at its edge, and as a hand on top. Its origin is where a head sits on its body. */
export function snowOnAHead(): Promise<THREE.Group> {
  const steps = 7;
  const outline = Array.from({ length: steps * 2 + 1 }, (_, i) => {
    const out = Math.min(i, steps * 2 - i) / steps;
    const far = HEAD.radius * (i < steps ? 0.95 : 1.02 + 0.2 * Math.sqrt(1 - out ** 2));
    return new THREE.Vector2(Math.sin(out * 0.75) * far, Math.cos(out * 0.75) * far);
  });
  return new Workbench("snow on a head").add("felt", plain(new THREE.LatheGeometry(outline, 18).translate(0, HEAD.y, 0)), "#f8fbff").glue();
}
const FLAKES = { count: 24, falls: 3.4, high: 2.8 };
/** February 2014: snow, a shut door, and somebody who has come a long way to ask. */
export const suitcaseInTheSnow = scene({
  still: 1.2,
  make: async () => {
    const snow = new Workbench("snow before a shut shop");
    for (const [x, z, radius] of [[-0.65, 0.35, 0.3], [0.5, 0.42, 0.36], [0.2, 0.34, 0.3], [-0.35, 0.5, 0.2]] as const) heap(snow, x, 0.05, z, radius);
    // On the awning, and hanging over its edge.
    for (let i = 0; i < 6; i++) heap(snow, -0.75 + i * 0.3, 2.03 - (i % 2) * 0.02, 0.36, 0.2, [1.1, 0.42, 1.25]);
    heap(snow, 0, 0.97, 0.36, 0.25, [2, 0.2, 0.6]);
    const [shop, shut, drifts, luggage, onHead, flake] = await Promise.all([counter({ wall: "#8f9bbd", trim: "#6d7aa6" }), shutter("#c4cbe0"), snow.glue(), suitcase("#ee8a7a"), snowOnAHead(), new Workbench("snowflake").add("felt", ball(0.042, 0, 0, 0, [1, 1, 1], 8), "#ffffff").glue()]);
    shut.position.set(0, HATCH.hole.bottom + HATCH.hole.high, 0.2);
    shop.add(shut, drifts);
    const { geometry, material } = flake.children[0] as THREE.Mesh;
    const flakes = new THREE.InstancedMesh(geometry, material, FLAKES.count);
    flakes.frustumCulled = false;
    return { shop, luggage, onHead, flakes };
  },
  pose: (stage, { shop, luggage, onHead, flakes }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.75]);
    const cold = Math.sin(time * 27) * 0.012;
    const asker: Person = { x: -side * 0.18, z: 0.38, size: 1.3, turn: -side * 0.12, lean: cold, color: DUCKS.coldStorage, looks: -side * 0.2, nods: 0.1, arms: [{ fore: 0.1, out: 0.1 }, { fore: 0.1, out: 0.1 }] };
    stage.person(asker);
    lay(luggage, [side * 0.62, -0.01, 0.66], { turn: -side * 0.25 });
    stage.pin(onHead, asker, [0, NECK, 0], { tilt: 0.1 });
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
  const paper = isWorn ? { background: "#f0dcd6", ink: "#6e5965", border: "#d3b3b0" } : { background: "#ffd0da", ink: "#5a2f4a", border: "#e0566f" };
  const { mesh } = new Label([{ text: "1 DUCK", size: 118 }], 0.42, 0.22, paper, 0.25);
  (mesh.material as THREE.Material).side = THREE.DoubleSide;
  return new THREE.Group().add(mesh);
}
const DUCK_SIZE = 2.1;
const SHELF = HATCH.hole.bottom + 0.01;
const MINDS = 5.4;
/** Seconds from and to: a ticket is taken out, the duck and the ticket are put away, and somebody else's duck is taken out. */
const [TICKET, MINDED, KEPT, NEXT_DUCK] = [[2.05, 2.5], [4.2, 4.65], [4.3, 4.75], [4.85, 5.3]] as const;
const along = (part: number, [from, to]: readonly [number, number]): number => clamp((part - from) / (to - from), 0, 1);
/** Years later, a bright new counter. Somebody hands over a duck, and gets a ticket for it. */
export const duckForATicket = scene({
  still: 4,
  looksAt: 1.3,
  touches: { shop: "the keeper stands in the hatch" },
  make: async () => {
    const [shop, bird] = await Promise.all([counter({ wall: "#ffd66e", trim: "#e2604e", sign: "WE MIND YOUR DUCK" }), duck(DUCK_SIZE)]);
    return { shop, bird, paper: ticket(false) };
  },
  pose: (stage, { shop, bird, paper }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    const { part } = stage.lap(time, MINDS);
    const over = lasts(part, 1.1, 1.9, MINDS), away = lasts(part, 2.1, 2.5, MINDS), comes = lasts(part, 2.5, 3.2, MINDS);
    const keeper: Person = { x: -side * 0.26, y: 0.7, z: -0.58, size: 0.95, turn: side * 0.1, tilt: 0.1 * over * (1 - away), looks: side * 0.45 * (1 - away * 0.4), nods: 0.12, color: DUCKS.bull, arms: [{ fore: 0.9 + over * 0.4 }, { fore: 0.9 + comes * 0.4 }] };
    // The wing on the side of the line, where nobody is in front of what it holds.
    const near = side > 0 ? 0 : 1;
    const hands = [0, 1].map((hand) => ({ fore: 1.25 - over * 0.25 + (hand === near ? comes * 0.9 : 0), out: -0.1 })) as [Arm, Arm];
    const guest: Person = { x: side * 0.7, z: 0.24, size: 1.25, turn: -side * 1.9, tilt: 0.07 * over * (1 - comes), looks: side * 0.45 * comes, nods: 0.16 * comes, color: DUCKS.whale, arms: hands };
    for (const person of [keeper, guest]) stage.person(person);
    const [held, shelf]: [At, At] = [[side * 0.34, 0.86, -0.02], [side * 0.3, SHELF, -0.24]];
    if (part < NEXT_DUCK[0]) {
      lay(bird, between(between(held, shelf, over, 0.16), [side * 0.34, SHELF, -0.33], away), { turn: -side * (0.9 - over * 0.8) });
      stage.fromBehind(bird, keeper, 1 - along(part, MINDED));
    } else {
      // Up from below the hatch, or it goes through the keeper.
      lay(bird, between([side * 0.4, 0.3, 0.02], held, along(part, NEXT_DUCK)), { turn: -side * 0.9 });
      stage.fromBehind(bird, guest, along(part, NEXT_DUCK));
    }
    stage.wasIn(paper, guest, near, {}, [side * 0.02, 0, 0.035]);
    lay(paper, between([-side * 0.12, SHELF + 0.2, -0.12], paper.position.toArray(), comes, 0.22), { turn: -side * 0.1, lean: -side * 0.12 }, 1.15);
    if (part < KEPT[0]) stage.fromBehind(paper, keeper, along(part, TICKET));
    else stage.fromBehind(paper, guest, 1 - along(part, KEPT));
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 1.9, { every: MINDS, seed })) audio.squeak();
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
const LANDS: readonly At[] = [[0.66, 0, 0.32], [0.1, 0, 0.46], [-0.5, 0, 0.3]];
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
    // Out of the dark behind the hatch.
    const start: At = [0, SHELF, -0.85];
    for (const [i, one] of [first, second, third].entries()) {
      const share = clamp((time - CASES.first - i * CASES.next) / CASES.takes, 0, 1);
      const [x, y, z] = LANDS[i]!;
      const landed = Math.max(0, time - CASES.first - i * CASES.next - CASES.takes);
      const lands = Math.exp(-landed * 6) * smoothstep(0, 0.06, landed);
      lay(one, share < 0.35 ? between(start, [0, SHELF, -0.12], share / 0.35) : between([0, SHELF, -0.12], [side * x, y, z], (share - 0.35) / 0.65, 0.3), { turn: side * (0.1 - i * 0.16) * share, lean: (1 - share) * share * 1.4 });
      one.scale.y *= 1 - lands * 0.18;
      one.visible = share > 0;
    }
    const comes = clamp((time - CASES.first - 3 * CASES.next) / 0.6, 0, 1);
    const caught = Math.max(0, time - CASES.shuts);
    const wriggles = Math.sin(caught * 22) * 0.05 * Math.sin(clamp(stage.lap(caught, 3).part / 0.55, 0, 1) * Math.PI);
    lay(last, between(start, [0, SHELF, -0.3], comes), { turn: side * 0.12, lean: wriggles });
    last.visible = comes > 0;
    lay(shut, [0, HATCH.hole.bottom + HATCH.hole.high, -0.42]);
    // It comes to rest on what is in the way.
    const open = 0.09, closed = 0.46;
    shut.scale.y = open + (closed - open) * springs(clamp(caught / 0.3, 0, 1));
  },
  sounds: (audio, before, time) => {
    if (before < CASES.shuts && time >= CASES.shuts) audio.creak(0.8);
  },
});

const ASKS = 8.8;
/** Seconds from and to: the notes are taken out, the ticket and then the notes are put away, and there is the ticket again. */
const [NOTES, TICKET_AWAY, NOTES_AWAY, TICKET_AGAIN] = [[0.05, 1.4], [5.7, 7], [6.4, 7.8], [7.62, 8.8]] as const;
/** More than nothing, and not a duck: three dollar notes, held like cards and leaning back. A coin would look like what the ducks stand for here. */
async function threeNotes(): Promise<THREE.Group> {
  const bench = new Workbench("the price of a duck");
  for (const i of [-1, 0, 1]) bench.add("matt", put(board(0.25, 0.13, 0.008, 0.003), 0, 0, 0).rotateZ(-i * 0.16).translate(i * 0.02, 0.07 - Math.abs(i) * 0.006, -i * 0.01), i === 0 ? "#cfe3bd" : "#b9d3a6");
  const notes = await bench.glue();
  const print = new Label([{ text: "$", size: 230 }], 0.22, 0.105, { background: "#d6e8c5", ink: "#4d7a4f", border: "#7da276" }, 0.25).mesh;
  // On the one in front.
  print.position.set(-0.02, 0.064, 0.016);
  print.rotation.z = 0.16;
  notes.add(print);
  notes.rotation.x = -0.35;
  return new THREE.Group().add(notes);
}
/** The same one, years later, and the same ticket, worn soft. Somebody else minds the shop now, and gives back what a duck cost on the day the shop shut. The duck stays on the shelf. Behind them somebody still waits. */
export const thePriceOfADuck = scene({
  still: 4.6,
  looksAt: 1.2,
  touches: { shop: "the clerk stands in the hatch" },
  make: async () => {
    const seat = new Workbench("box to sit on").add("wood", put(board(0.44, 0.16, 0.38, 0.03), 0, 0.08, 0));
    const [shop, bird, box, price] = await Promise.all([counter({ wall: "#f0dfb8", trim: "#c79a90" }), duck(DUCK_SIZE), seat.glue(), threeNotes()]);
    return { shop, bird, box, price, worn: ticket(true), waiting: ticket(true) };
  },
  pose: (stage, { shop, bird, box, price, worn, waiting }, time) => {
    const { side } = stage;
    lay(shop, [0, 0, -0.62]);
    lay(bird, [-side * 0.36, SHELF, -0.33], { turn: side * 0.1 });
    const { part } = stage.lap(time, ASKS);
    const gives = smoothstep(0.2, 0.95, part), reaches = smoothstep(1.3, 2.3, part), taken = smoothstep(2.3, 2.9, part), turns = smoothstep(3, 4.4, part), again = smoothstep(ASKS - 1.55, ASKS - 0.05, part);
    // Beside the hatch, so that whoever rides by sees what is handed over. Then away from it with what there is, and back for the next time.
    const away = turns * (1 - again);
    const guest: Person = { x: side * 0.5, z: 0.5, size: 1.25, turn: -side * (2.1 - away * 1.9), nods: 0.05 + away * 0.3, color: DUCKS.whale, arms: [{ fore: 1.3, out: -away * 0.3 }, { fore: 1.3, out: -away * 0.3 }] };
    stage.person(guest);
    const hands = { fore: 0.9 + reaches * (1 - taken) * 0.6, out: 0.05 };
    const clerk: Person = { x: side * 0.16, y: 0.68, z: -0.62, size: 1, tilt: reaches * (1 - taken) * 0.14, nods: 0.12, color: DUCKS.moon, arms: [hands, hands] };
    stage.person(clerk);
    const [given, kept, brings] = [new THREE.Object3D(), new THREE.Object3D(), new THREE.Object3D()];
    // From the wing of the one into the wing of the other, on the side of the line, where nobody is in front of it.
    const wing = side > 0 ? 0 : 1;
    stage.wasIn(given, clerk, wing, {}, [0, 0, 0.1]);
    stage.wasIn(kept, guest, wing, {}, [-side * 0.043, 0, 0.061]);
    stage.wasIn(brings, guest, wing, {}, [-side * 0.025, 0, 0.035]);
    const lies: At = [given.position.x, SHELF, given.position.z];
    lay(price, between(between(lies, given.position.toArray(), reaches), kept.position.toArray(), taken, 0.12));
    if (part < NOTES_AWAY[0]) stage.fromBehind(price, clerk, along(part, NOTES));
    else stage.fromBehind(price, guest, 1 - along(part, NOTES_AWAY));
    // It stays where the clerk has put it down.
    const isNext = part > TICKET_AGAIN[0];
    const shown = isNext ? 0 : gives;
    lay(worn, between(brings.position.toArray(), [side * 0.24, HATCH.hole.bottom + 0.105, -0.235], shown, 0.08), { tilt: -0.5 - shown * 0.12, lean: 0.12 });
    // Nobody sees the first sixth of the way.
    if (isNext) stage.fromBehind(worn, guest, 0.17 + along(part, TICKET_AGAIN) * 0.83);
    else {
      // No further than nobody sees it any more, or it goes through the wall of the hall.
      stage.fromBehind(worn, clerk, 1 - along(part, TICKET_AWAY) * 0.47);
      worn.visible = part < TICKET_AWAY[1];
    }
    const sitter: Person = { x: -side * 0.36, y: 0.15, z: 0.98, size: 0.8, turn: -side * 0.1, nods: 0.22, color: DUCKS.shill, arms: [{ to: [-0.17, 0.32, 0.335] }, { to: [0.17, 0.32, 0.335] }] };
    lay(box, [-side * 0.36, 0, 0.95], { turn: -side * 0.1 });
    stage.person(sitter);
    // On the chest, under the bill, where whoever rides by can read it.
    stage.pin(waiting, sitter, [0, 0.25, 0.39], { tilt: -0.12, size: 0.8 });
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 2.8, { every: ASKS, seed })) audio.tock(1, 0.4);
  },
});
