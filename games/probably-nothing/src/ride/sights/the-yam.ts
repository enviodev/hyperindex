import type * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, cord, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person, springs } from "../rooms/people.ts";
import { glowing, shine } from "./glow.ts";
import { passes } from "./laps.ts";
import { type At, DUCKS, flies, lay, onPinned, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { comesRound, lasts, sway } from "./sight.ts";

/** One metre long, lying along x, with its middle at the origin and three leaves at its end. */
export function yam({ isCracked = false, hasPlaster = false } = {}): Promise<THREE.Group> {
  const bench = new Workbench(`yam ${isCracked} ${hasPlaster}`);
  // The large one stands in shade, where the darker one looks like a rock.
  const skin = isCracked ? "#ffa04a" : "#ef8447";
  bench.add("gloss", ball(0.3, 0, 0, 0, [1.35, 1, 1], 28), skin).add("gloss", ball(0.2, 0.3, 0.01, 0, [1.2, 0.95, 0.95], 20), skin).add("gloss", ball(0.17, -0.36, -0.01, 0, [1.25, 0.9, 0.9], 20), skin);
  for (const [x, y, lean] of [[-0.3, 0.09, 0.3], [-0.1, 0.17, 0], [0.2, 0.08, -0.2], [0.02, -0.1, 0.1], [0.34, -0.04, 0]] as const) bench.add("gloss", ball(0.05, x, y, Math.sqrt(Math.max(0, 0.088 - y * y - (x * 0.62) ** 2)) - 0.008, [1.5, 0.22, 0.35], 10).rotateZ(lean * 0.2), "#c95f30");
  for (const [x, lean] of [[0.48, -0.5], [0.52, -1.1], [0.45, 0.1]] as const) bench.add("felt", put(ball(0.1, 0, 0.1, 0, [0.5, 1.1, 0.25], 12), 0, 0, 0, { lean }).translate(x, 0.05, 0), "#6fb75f");
  if (isCracked) {
    for (const lean of [-0.7, -0.25, 0.25, 0.7]) bench.add("felt", put(ball(0.11, 0, 0.12, 0, [0.5, 1.2, 0.25], 12), 0, 0, 0, { lean }).translate(0, 0.26, 0.04), "#6fb75f");
    const crack = [[-0.1, 0.29, 0.12], [-0.02, 0.2, 0.235], [-0.12, 0.09, 0.29], [0, -0.02, 0.305], [-0.08, -0.14, 0.272], [0, -0.23, 0.2]] as const;
    bench.add("gloss", cord(crack, 0.026, 30), "#4a2a3a");
    bench.add("gloss", cord([[-0.12, 0.09, 0.29], [-0.24, 0.12, 0.255], [-0.31, 0.06, 0.24]], 0.016, 12), "#4a2a3a").add("gloss", cord([[0, -0.02, 0.305], [0.13, 0.03, 0.29], [0.2, -0.03, 0.27]], 0.016, 12), "#4a2a3a");
  }
  if (hasPlaster) for (const lean of [0.7, -0.7]) bench.add("felt", put(board(0.34, 0.12, 0.03, 0.014), 0, 0, 0, { lean }).translate(-0.05, 0.05, 0.3), "#ffe3b8").add("felt", put(board(0.1, 0.1, 0.034, 0.014), 0, 0, 0, { lean }).translate(-0.05, 0.05, 0.302), "#fff6e8");
  return bench.glue();
}
/** With earth in it. Its rim is 0.5 high. */
export function pot(): Promise<THREE.Group> {
  const bench = new Workbench("pot of earth").add("felt", put(turned(0.42, 0.3, 0.44, 28, 0.04), 0, 0.22, 0), "#d9793f").add("felt", put(turned(0.48, 0.46, 0.12, 28, 0.035), 0, 0.46, 0), "#e58f55");
  return bench.add("matt", put(turned(0.41, 0.41, 0.04, 28, 0.02), 0, 0.51, 0), "#7a4a3a").glue();
}

const PLANTS = { every: 5, down: 1.4, gone: 3.6, next: 4.3 };
/** Where a bit of earth goes when it is patted too hard, now and then: up to a head, and off it again. */
const CLOD = { hit: 2.13, lands: 2.45, shakes: 2.85, falls: 3.15, gone: 3.5, y: 0.44 };
/** How deep the yam goes, in the end. */
const DEEP = 0.36;
/** Somebody plants it. It is as long as a wing. */
export const yamIsPlanted = scene({
  still: 1.2,
  looksAt: 0.75,
  make: async () => {
    const [earth, seed, clod] = await Promise.all([pot(), yam(), new Workbench("bit of earth").add("matt", ball(0.075, 0, 0, 0, [1.3, 0.8, 1.1], 9), "#7a4a3a").glue()]);
    return { earth, seed, clod };
  },
  pose(stage, { earth, seed, clod }, time) {
    const { side } = stage;
    const { part, isFumble } = stage.lap(time, PLANTS.every);
    const down = smoothstep(0.4, PLANTS.down, part);
    const isDown = lasts(part, 0.4, PLANTS.down, PLANTS.every, PLANTS.every - PLANTS.gone);
    lay(earth, [-side * 0.37, 0, 0.4], {}, 1.05);
    const pats = part > PLANTS.down && part < PLANTS.gone ? Math.abs(Math.sin((part - PLANTS.down) * 4.284)) : 0;
    const shakes = isFumble ? Math.sin(clamp((part - CLOD.shakes) / 0.5, 0, 1) * Math.PI * 4) * 0.5 : 0;
    const pat = 1.5 - isDown * 0.35 + pats * 0.3;
    const maker: Person = { x: side * 0.4, z: 0, size: 1.4, turn: -side * 0.7, tilt: isDown * 0.16, looks: shakes, nods: 0.25, arms: [{ fore: pat, out: -0.1 }, { fore: pat, out: -0.1 }], color: DUCKS.moon };
    stage.person(maker);
    // From its wings into the earth, and deeper with every pat.
    const isNext = part > PLANTS.next;
    const sinks = isNext ? 0 : smoothstep(PLANTS.down + 0.2, PLANTS.gone, part);
    const lies = isNext ? 0 : down;
    lay(seed, [-side * (0.03 + lies * 0.34), 0.93 - lies * 0.27 - pats * 0.02 - sinks * DEEP, 0.38 + Math.sin(lies * Math.PI) * 0.08], { lean: 0.35 * lies }, 0.66);
    if (isNext) stage.fromBehind(seed, maker, (part - PLANTS.next) / (PLANTS.every - 0.1 - PLANTS.next), side > 0 ? -1 : 1);
    else seed.visible = sinks < 1;
    clod.visible = isFumble && part > CLOD.hit && part < CLOD.gone;
    stage.wear(clod, maker, {}, [0, CLOD.y, 0.02]);
    const onTheHead = clod.position.toArray();
    const inTheEarth: At = [-side * 0.37, 0.44, 0.4];
    if (part < CLOD.lands) {
      lay(clod, inTheEarth, {}, clod.scale.x);
      flies(clod, clamp((part - CLOD.hit) / (CLOD.lands - CLOD.hit), 0, 1), onTheHead, {}, 0.25);
    } else flies(clod, clamp((part - CLOD.falls) / (CLOD.gone - CLOD.falls), 0, 1), inTheEarth, {}, 0.15);
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, PLANTS.down, { every: PLANTS.every, seed })) audio.pop(0.7, 0.5);
  },
});

/** The next night. It is wider than its corner of the hall, and two of the makers hold it together. */
export const yamIsTooBig = scene({
  still: 0.5,
  make: async () => {
    const torch = new Workbench("torch for a yam").add("gloss", put(turned(0.045, 0.045, 0.22, 14, 0.01), 0, 0, 0.02, { tilt: Math.PI / 2 }), "#e2604e").add("gloss", put(turned(0.085, 0.05, 0.09, 16, 0.012), 0, 0, 0.17, { tilt: Math.PI / 2 }), "#e2604e");
    const [earth, big, held] = await Promise.all([pot(), yam({ isCracked: true }), torch.glue()]);
    return { earth, big, held, light: glowing(ball(0.07, 0, 0, 0.21, [1, 1, 0.4]), "#fff0b0") };
  },
  pose(stage, { earth, big, held, light }, time) {
    const { side } = stage;
    const swells = sway(time, 1.6);
    lay(earth, [-side * 0.12, 0, -0.4], {}, 1.05);
    lay(big, [-side * 0.14, 1.04, -0.18], { lean: 0.12 + Math.sin(time * 2.2) * 0.02 }, 1.5 + swells * 0.08);
    const push = 0.18 - swells * 0.08;
    const left: Person = { x: -0.62, z: 0.42, size: 1.15, turn: 2.6, tilt: push, looks: -0.4, arms: [{ out: 0.4, fore: 1.9 }, { out: 0.4, fore: 1.9 }], color: DUCKS.moon };
    stage.person(left);
    const right: Person = { x: 0.62, z: 0.55, size: 1.15, turn: -2.4, tilt: push * 0.6, looks: 0.7, arms: [{ out: 0.5, fore: 2 }, { out: 0.1, fore: 1.3 }], color: DUCKS.hodler };
    stage.person(right);
    for (const part of [held, light]) stage.hold(part, right, 1, { turn: 0.2, tilt: -0.5 });
    shine(light, 2.2);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, 0.8, 1.6)) audio.creak(0.7);
  },
});

const SHOWS = { every: 4.5 };
/** Of the card, for a duck a metre tall, and how far down its stick it is held. */
const [OVERHEAD, HELD_AT] = [[0.27, 1.14, 0.29], -0.62] as const;
/** It is small again, and has a plaster. One of the makers is sorry. */
export const yamIsSorry = scene({
  still: 2,
  looksAt: 0.8,
  make: async () => {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const [earth, small] = await Promise.all([pot(), yam({ hasPlaster: true })]);
    const { mesh } = new Label([{ text: "SORRY", size: 260, font: FONTS.hand, weight: 400 }], 0.78, 0.42, { background: "#fff6df", ink: "#4a3a6a", border: "#d9793f" }, 0.25);
    const stick = await new Workbench("stick of a card").add("wood", put(board(0.045, 0.75, 0.03, 0.01), 0, -0.45, -0.025)).glue();
    mesh.add(stick);
    return { earth, small, card: mesh };
  },
  pose(stage, { earth, small, card }, time) {
    const { part } = stage.lap(time, SHOWS.every);
    const bows = smoothstep(0.4, 1, part) * (1 - smoothstep(2.6, 3.3, part));
    lay(earth, [0.58, 0, 0.25], {}, 1.05);
    lay(small, [0.58, 0.63 + springs(clamp(part / 0.6, 0, 1)) * (1 - smoothstep(SHOWS.every - 0.7, SHOWS.every, part)) * 0.05, 0.27], { lean: 0.12, turn: -0.15 }, 0.62);
    const pose = { tilt: -bows * 0.1 };
    const maker: Person = { x: -0.38, z: 0, size: 1.4, turn: 0.15, tilt: bows * 0.14, nods: 0.15 + bows * 0.3, arms: [{ out: 0.15, fore: 0.3 }, { to: onPinned([0, HELD_AT, -0.04], OVERHEAD, pose) }], color: DUCKS.moon };
    stage.person(maker);
    // Overhead, where nothing on the wagon is before it.
    stage.pin(card, maker, OVERHEAD, pose);
  },
});
