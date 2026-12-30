import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, cutOut, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound, sway } from "./sight.ts";

const BANK = { wide: 2.1, high: 1.72, door: { wide: 0.86, high: 1.34 }, steps: 0.12 };
/** A bank that is only its front: a gable on four columns, and a hole where its door is. Its back is at z = 0. */
async function bank(): Promise<THREE.Group> {
  const { wide, high, door, steps } = BANK;
  const bench = new Workbench("front of a bank");
  const wall = new THREE.Shape().moveTo(-wide / 2, 0).lineTo(-door.wide / 2, 0).lineTo(-door.wide / 2, door.high).lineTo(door.wide / 2, door.high).lineTo(door.wide / 2, 0).lineTo(wide / 2, 0).lineTo(wide / 2, high).lineTo(-wide / 2, high).closePath() as THREE.Shape;
  bench.add("felt", cutOut(wall, 0.12, 0.015).translate(0, steps, 0.06), "#f3dcc0").add("felt", put(board(wide - 0.2, high - 0.1, 0.03, 0.01), 0, steps + high / 2, 0.02), "#584a72");
  const gable = new THREE.Shape().moveTo(-wide / 2 - 0.14, 0).lineTo(wide / 2 + 0.14, 0).lineTo(0, 0.56).closePath() as THREE.Shape;
  bench.add("felt", cutOut(gable, 0.44, 0.03).translate(0, steps + high + 0.16, 0.04), "#fff0dc").add("felt", put(board(wide + 0.3, 0.2, 0.5, 0.03), 0, steps + high + 0.07, 0.27), "#fff0dc");
  bench.add("gloss", put(turned(0.13, 0.13, 0.06, 24, 0.02), 0, steps + high + 0.34, 0.52, { tilt: Math.PI / 2 }), "#3f86dd");
  for (const x of [-0.93, -0.58, 0.58, 0.93]) {
    bench.add("felt", put(turned(0.09, 0.11, high - 0.1, 18, 0.02), x, steps + high / 2, 0.38), "#ffffff");
    for (const y of [0.05, high - 0.06]) bench.add("felt", put(board(0.27, 0.1, 0.27, 0.025), x, steps + y, 0.38), "#fff0dc");
  }
  return bench.add("felt", put(board(wide + 0.3, steps, 0.72, 0.03), 0, steps / 2, 0.36), "#d9c6b4").glue();
}
/** Its upper edge is at the origin. */
function shutterOfBank(): Promise<THREE.Group> {
  const { door } = BANK;
  const bench = new Workbench("shutter of a bank");
  for (let i = 0; i < 8; i++) bench.add("gloss", put(board(door.wide - 0.02, door.high / 8, 0.05, 0.02), 0, -(i + 0.5) * (door.high / 8), 0), i % 2 ? "#8fa6df" : "#7b93cf");
  return bench.glue();
}
function words(text: string, ink: string): THREE.Mesh {
  return new Label([{ text, size: 216 }], 0.86, 0.38, { background: "#fff6df", ink, border: ink }, 0.25).mesh;
}
/** Its stick is so long that the door behind it is seen under the edge of the cloth. */
const STICK = 1.14;
/** Up, with its handle at the origin. */
function umbrella(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`umbrella ${color}`);
  const cloth = new THREE.LatheGeometry([[0, 0.98], [0.2, 0.93], [0.4, 0.8], [0.52, 0.62], [0.5, 0.62], [0.38, 0.77], [0.19, 0.89], [0, 0.94]].map(([x, y]) => new THREE.Vector2(x, STICK - 0.98 + y!)), 8);
  bench.add("felt", plain(cloth), color).add("gloss", put(turned(0.016, 0.016, STICK, 8, 0.004), 0, STICK / 2, 0), "#4a3a6a").add("gloss", ball(0.03, 0, STICK + 0.03, 0, [1, 1.4, 1], 10), "#fff6e8");
  for (let i = 0; i < 8; i++) bench.add("felt", ball(0.035, Math.sin((i * Math.PI) / 4) * 0.52, STICK - 0.36, Math.cos((i * Math.PI) / 4) * 0.52, [1, 1, 1], 8), "#fff6e8");
  return bench.add("gloss", cutTorus(0.045, 0.018, Math.PI).rotateZ(Math.PI).translate(0.045, 0, 0), "#a86f45").glue();
}
/** The same two on Friday and on Monday. */
const THEY = [
  { x: -0.54, z: 0.75, size: 1.06, turn: 2.5, color: DUCKS.bull, cloth: "#ffc83d" },
  { x: 0.76, z: 0.8, size: 1.1, turn: -2.5, color: DUCKS.moon, cloth: "#5fb0ae" },
] as const;
const umbrellas = async () => Object.fromEntries((await Promise.all(THEY.map(({ cloth }) => umbrella(cloth)))).map((one, i) => [`umbrella${i}`, one])) as Record<`umbrella${0 | 1}`, THREE.Group>;

const TURNS = { from: 1, to: 1.7 };
/** Friday, and it rains. The sign on the door turns over: closed. */
export const bankIsShut = scene({
  still: 3,
  make: async () => {
    const sign = await new Workbench("sign on the door of a bank").add("gloss", put(board(0.92, 0.44, 0.03, 0.02), 0, 0, 0), "#4a3a6a").glue();
    const [open, closed] = [words("OPEN", "#3d8a55"), words("CLOSED", "#c8402f")];
    open.position.z = 0.02;
    closed.position.z = -0.02;
    closed.rotation.y = Math.PI;
    sign.add(open, closed);
    const [front, shut, three] = await Promise.all([bank(), shutterOfBank(), umbrellas()]);
    return { front, shut, sign, ...three };
  },
  pose(stage, { front, shut, sign, ...three }, time) {
    lay(front, [0, 0, -0.75]);
    lay(shut, [0, BANK.steps + BANK.door.high, -0.61]);
    const turns = smoothstep(TURNS.from, TURNS.to, time);
    const swings = Math.sin((time - TURNS.to) * 7) * 0.25 * Math.exp(-Math.max(0, time - TURNS.to) * 1.6) * Number(time > TURNS.to);
    lay(sign, [0, 1.64, -0.28], { turn: turns * Math.PI + swings }, 1.15);
    for (const [i, one] of THEY.entries()) {
      const person: Person = { ...one, z: one.z + 0.1, lean: Math.sin(time * 1.6 + i * 2) * 0.03, looks: Math.sin(time * 0.9 + i * 2.2) * 0.5, nods: -0.12, arms: [{ out: 0.05 }, { out: 0.1, fore: 1.35 }] };
      stage.person(person);
      stage.hold(three[`umbrella${i as 0 | 1}`], person, 1, { lean: 0.05 }, [0, 0, 0.05]);
      three[`umbrella${i as 0 | 1}`].scale.setScalar(0.8);
    }
  },
  sounds(audio, before, time) {
    if (before < TURNS.to && time >= TURNS.to) audio.tock(-2);
  },
});

const OPENS = { from: 0.8, to: 2.2 };
const STANDS_UP = { from: 1.8, to: 2.9 };
/** Monday, and the sun is out. The shutter goes up, the coin gets up, and the umbrellas are put away. */
export const bankOpens = scene({
  still: 4,
  make: async () => {
    const [front, shut, blue, three] = await Promise.all([bank(), shutterOfBank(), coin("dollar", 0.52), umbrellas()]);
    return { front, shut, blue, sign: words("OPEN", "#3d8a55"), ...three };
  },
  pose(stage, { front, shut, blue, sign, ...three }, time) {
    lay(front, [0, 0, -0.75]);
    lay(shut, [0, BANK.steps + BANK.door.high, -0.61]);
    shut.scale.y = 1 - smoothstep(OPENS.from, OPENS.to, time) * 0.93;
    lay(sign, [0, 1.62, -0.34], {}, 0.95);
    const up = smoothstep(STANDS_UP.from, STANDS_UP.to, time);
    const wobbles = Math.sin((time - STANDS_UP.to) * 9) * 0.12 * Math.exp(-Math.max(0, time - STANDS_UP.to) * 1.8) * Number(time > STANDS_UP.to);
    // It has been lying on its back since Friday.
    lay(blue, [0.02, 0.09 + up * 0.44, 0.62], { tilt: -1.5 * (1 - up), lean: wobbles, turn: 0.15 });
    for (const [i, one] of THEY.entries()) {
      const cloth = three[`umbrella${i as 0 | 1}`];
      const glad = Math.abs(Math.sin(time * 5 + i)) * 0.09 * up;
      const person: Person = { ...one, y: glad, turn: -Math.sign(one.x) * (2.7 - up * 1.7), nods: -0.1, arms: [{ out: 0.1 + up * 2.2 * i }, { out: 0.1 + up * 2.2 * Number(i === 0) }] };
      stage.person(person);
      // Nobody holds on to them any more.
      const rolls = clamp((time - 1) / 3.5, 0, 1);
      // On the edge of the cloth and the end of the handle, and round that end, as an open umbrella rolls.
      lay(cloth, [0.2 + i * 0.58, 0.05, 1.42 - i * 0.12], { tilt: Math.PI / 2 - Math.atan(0.52 / (STICK - 0.36)) + 0.07, turn: -rolls }, 0.58);
      cloth.rotateY(-rolls * 1.58);
    }
  },
  sounds(audio, before, time) {
    if (before < OPENS.from && time >= OPENS.from) audio.creak(1.2);
    if (before < STANDS_UP.to && time >= STANDS_UP.to) audio.plate();
  },
});

const NEWS = { every: 4.6, heard: 1.2 };
/** Breakfast on Sunday. The radio says something, and nobody moves. */
export const sundayRadio = scene({
  still: 2,
  make: async () => {
    const table = new Workbench("breakfast on Sunday").add("wood", put(turned(0.56, 0.56, 0.07, 40, 0.03), 0, 0.56, 0)).add("wood", put(turned(0.08, 0.1, 0.5, 16, 0.02), 0, 0.27, 0)).add("wood", put(turned(0.32, 0.36, 0.06, 28, 0.02), 0, 0.03, 0)).add("felt", put(turned(0.47, 0.47, 0.02, 36, 0.008), 0, 0.6, 0), "#ffffff");
    for (const x of [-0.32, 0.32]) table.add("gloss", put(turned(0.14, 0.09, 0.1, 24, 0.025), x, 0.65, 0.22), x < 0 ? "#6fb4ee" : "#ee8a7a").add("gloss", put(turned(0.115, 0.115, 0.01, 20, 0.003), x, 0.7, 0.22), "#fff6e0");
    const radio = new Workbench("radio on Sunday").add("wood", put(board(0.58, 0.38, 0.22, 0.06), 0, 0.2, 0)).add("felt", put(turned(0.13, 0.13, 0.03, 26, 0.01), -0.12, 0.2, 0.11, { tilt: Math.PI / 2 }), "#f7cf7a").add("gloss", cutTorus(0.13, 0.018, Math.PI * 2).translate(-0.12, 0.2, 0.125), "#fff6e8");
    for (const y of [0.13, 0.27]) radio.add("gloss", put(turned(0.04, 0.04, 0.05, 14, 0.01), 0.16, y, 0.12, { tilt: Math.PI / 2 }), "#fff6e8");
    radio.add("gloss", put(turned(0.01, 0.01, 0.55, 8, 0.003), 0.3, 0.6, -0.05, { lean: -0.4 }), "#c9d3df").add("gloss", ball(0.025, 0.41, 0.86, -0.05), "#e2604e");
    const spoon = () => new Workbench("spoon").add("gloss", ball(0.075, 0, 0.16, 0, [0.8, 1.2, 0.35], 12), "#dfe6ee").add("gloss", put(turned(0.016, 0.02, 0.26, 8, 0.004), 0, -0.02, 0), "#dfe6ee").glue();
    // As one draws what is heard: three arcs, one after the other.
    const waves = new Workbench("what the radio says");
    for (const [i, radius] of [0.2, 0.32, 0.44].entries()) waves.add("felt", cutTorus(radius, 0.02 + i * 0.003, 1.3).rotateZ(Math.PI - 0.65), "#ffc83d");
    const buttons = () => {
      const bench = new Workbench("front of pyjamas");
      for (const y of [0, -0.1, -0.2]) bench.add("gloss", ball(0.022, 0, y, 0.02 - y * 0.16, [1, 1, 0.5], 8), "#fff6e8");
      for (const side of [-1, 1]) bench.add("felt", ball(0.06, side * 0.055, 0.05, 0, [1, 0.5, 0.45], 10).rotateZ(-side * 0.25), "#fff6e8");
      return bench.glue();
    };
    const [board_, set, sound, one, two, front, otherFront] = await Promise.all([table.glue(), radio.glue(), waves.glue(), spoon(), spoon(), buttons(), buttons()]);
    return { table: board_, set, sound, one, two, front, otherFront };
  },
  pose(stage, { table, set, sound, one, two, front, otherFront }, time) {
    lay(table, [0, 0, 0]);
    lay(set, [0, 0.6, -0.12]);
    const part = time % NEWS.every;
    const talks = Math.sin(time * 12) * 0.5 + 0.5;
    set.scale.y = 1 + talks * 0.03;
    lay(sound, [0, 1.16, -0.1], { lean: -Math.PI / 2 }, 1 + talks * 0.16);
    // They hold their spoons, and their breath.
    const hears = smoothstep(NEWS.heard, NEWS.heard + 0.25, part) * (1 - smoothstep(4, 4.5, part));
    for (const [spoon, pyjamas, side, color] of [[one, front, -1, DUCKS.whale], [two, otherFront, 1, DUCKS.dog]] as const) {
      const hand = side < 0 ? 1 : 0;
      const lifts = { out: 0.1, fore: 0.7 + smoothstep(0.2, 0.9, part) * 0.95 * (1 - smoothstep(4, 4.5, part)) };
      const person: Person = { x: side * 0.68, z: 0.05 + sway(time, 3) * 0.004, size: 1.3, turn: -side * 0.85, looks: -side * 0.2, nods: 0.16 - hears * 0.12, tilt: hears * 0.05, arms: hand ? [{ out: 0.1, fore: 0.6 }, lifts] : [lifts, { out: 0.1, fore: 0.6 }], color };
      stage.person(person);
      stage.pin(pyjamas, person, [0, 0.4, 0.178]);
      stage.hold(spoon, person, hand, { lean: side * 0.35 }, [0, 0.03, 0.06]);
    }
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, NEWS.heard, NEWS.every)) audio.tock(4, 0.5);
  },
});
