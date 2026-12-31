import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, cord, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person, springs } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { shine } from "./glow.ts";
import { type Lap, lapAt, passes } from "./laps.ts";
import { lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { Sight, type SightHost, type Spot, sway } from "./sight.ts";
import { HOUSE, yellowDoor } from "./yellow-door.ts";

/** Seconds from one coin that it has worked for to the next. */
const EVERY = 3.4;
/** When it comes out of its slot, and when the cook rolls it over to the others. */
const [OUT, KEPT] = [1.2, 2.8];
const RADIUS = 0.14;
const COAT = new THREE.Color("#ee8a7a");
const CREAM = "#fbecd0";
const PEACH = "#f7b48c";

/** A computer like the one at home, on a stool. A slow fan is all of its front. */
export async function computer(isOff: boolean): Promise<{ body: THREE.Group; fan: THREE.Group }> {
  const body = new Workbench(`home computer ${isOff}`);
  body.add("gloss", put(board(0.72, 0.62, 0.6, 0.11), 0, 0.36, 0), CREAM).add("gloss", put(cutTorus(0.215, 0.045, Math.PI * 2), -0.08, 0.37, 0.3), PEACH).add("gloss", put(turned(0.2, 0.2, 0.03, 28, 0.01), -0.08, 0.37, 0.295, { tilt: Math.PI / 2 }), "#8a6a9a");
  body.add("gloss", put(board(0.12, 0.26, 0.04, 0.016), 0.26, 0.42, 0.295), "#8a6a9a").add("gloss", ball(0.035, 0.26, 0.2, 0.3, [1, 1, 0.6], 10), isOff ? PEACH : "#7fdca0");
  for (const side of [-1, 1]) body.add("gloss", ball(0.08, side * 0.25, 0.04, 0.12, [1, 0.6, 1.4]), PEACH);
  body.add("gloss", put(turned(0.13, 0.17, 0.1, 18, 0.03), 0, 0.71, -0.02), PEACH).add("gloss", put(board(0.66, 0.52, 0.42, 0.12), 0, 1, -0.02), CREAM);
  body.add("gloss", put(board(0.53, 0.39, 0.05, 0.07), 0, 1.01, 0.185), isOff ? "#8f8ccf" : "#ffd3a8");
  // What it is doing: digging for a coin. Once it needn't, it's night.
  if (isOff) body.add("gloss", cutTorus(0.085, 0.034, Math.PI * 1.1).rotateZ(-1.9).translate(0, 1.02, 0.214), "#fff0b8");
  else {
    body.add("gloss", put(turned(0.022, 0.022, 0.27, 10, 0.008), 0, 0, 0.214, { lean: 0.75 }).translate(0, 0.99, 0), "#a86f45");
    body.add("gloss", cutTorus(0.17, 0.03, 1.5).rotateZ(1.57).translate(0.02, 0.965, 0.218), "#6a5a9a");
  }
  const fan = new Workbench("fan of a home computer").add("gloss", ball(0.05, 0, 0, 0.01, [1, 1, 0.6], 12), PAINT.cream);
  for (const turn of [0, 1, 2]) fan.add("gloss", ball(0.075, 0.105, 0, 0, [1.05, 0.72, 0.22], 14).rotateZ((turn * Math.PI * 2) / 3), "#fff0dc");
  const parts = await Promise.all([body.glue(), fan.glue()]);
  parts[1].position.set(-0.08, 0.37, 0.325);
  return { body: parts[0], fan: parts[1] };
}
/** The same computer in one piece, for a whole row of them that dig, or that sleep. */
export async function oneOfMany(isOff: boolean): Promise<{ parts: { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }[] }> {
  const { body, fan } = await computer(isOff);
  const [front, blades] = [body.children[0], fan.children[0]] as [THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, THREE.Mesh];
  return { parts: [{ geometry: mergeGeometries([front.geometry, blades.geometry.clone().translate(...fan.position.toArray())]), material: front.material }] };
}
const EGG = { every: 2.3, high: 0.3 };
/** It works for coins at home. It gets so warm that somebody has breakfast off it. */
export const friesEggs = scene({
  still: OUT + 1.5,
  make: async () => {
    const pan = new Workbench("pan on a computer").add("gloss", put(turned(0.27, 0.23, 0.09, 32, 0.025), 0, 0.045, 0), "#584a72").add("gloss", put(turned(0.23, 0.23, 0.012, 30, 0.004), 0, 0.088, 0), "#6f628c").add("wood", put(board(0.42, 0.05, 0.07, 0.022), -0.45, 0.07, 0));
    const egg = new Workbench("egg on a computer").add("felt", ball(0.17, 0, 0, 0, [1.1, 0.12, 0.95], 20), "#ffffff").add("felt", ball(0.09, -0.1, 0.004, 0.07, [1.1, 0.16, 1], 14), "#ffffff").add("gloss", ball(0.078, 0.02, 0.022, 0, [1, 0.6, 1], 16), "#ffb52e");
    const [{ body, fan }, frying, breakfast, earned] = await Promise.all([computer(false), pan.glue(), egg.glue(), coin("bitcoin", RADIUS)]);
    return { body, fan, frying, breakfast, earned };
  },
  pose(stage, { body, fan, frying, breakfast, earned }, time) {
    const x = 0.15;
    lay(body, [x, 0, 0]);
    lay(fan, [x - 0.08, 0.37, 0.325], { lean: -time * 2.4 });
    const hop = Math.sin(clamp(stage.lap(time, EGG.every).part / 0.55, 0, 1) * Math.PI);
    const top = 1.27;
    const shakes = Math.sin(time * 14) * 0.012 * (1 - hop);
    lay(frying, [x + shakes, top, 0], { turn: 0.35, tilt: 0.12, lean: -hop * 0.06 }, 1.2);
    lay(breakfast, [x + shakes, top + 0.125 + hop * EGG.high, 0.01], { turn: -0.35, tilt: 0.12 + hop * 0.5 }, 1.25);
    const cook: Person = { x: -0.6, z: 0.2, size: 1.35, turn: 0.75, nods: -0.2 - hop * 0.08, arms: [{ out: 0.1, fore: 0.3 }, { out: 0.3, fore: 2.1 + hop * 0.12 }], color: COAT };
    stage.person(cook);
    const { part } = stage.lap(time, EVERY);
    const age = part - OUT;
    const slides = clamp(age / 0.12 + 1, 0, 1);
    const flown = clamp(age / 0.4, 0, 1);
    const stands = springs(clamp((age - 0.4) / 0.5, 0, 1));
    lay(earned, [x + 0.26, 0.42 * (1 - flown ** 2) + (RADIUS + 0.02) * flown ** 2 + Math.sin(flown * Math.PI) * 0.12, slides * 0.3 + flown * 0.32], { turn: (1 - flown) * 1.57, lean: (1 - stands) * 0.5 * flown });
    earned.visible = slides > 0;
    if (part > KEPT) stage.fromBehind(earned, cook, 1 - (part - KEPT) / (EVERY - 0.1 - KEPT));
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, OUT + 0.4, { every: EVERY, seed })) audio.pop(1.5, 0.35);
  },
});

/** Three of them have moved into a shed. Whenever they try harder, the lamp in the house beside it goes dim. */
export const noisyShed = scene({
  still: 1.4,
  looksAt: 1,
  size: 1,
  make: async () => {
    const shed = new Workbench("shed full of computers").add("wood", put(board(1.32, 0.07, 0.8, 0.02), 0, 0.03, 0)).add("wood", put(board(1.32, 1.55, 0.06, 0.02), 0, 0.8, -0.38));
    for (const side of [-1, 1]) shed.add("wood", put(board(0.07, 1.5, 0.78, 0.02), side * 0.64, 0.78, 0)).add("felt", put(board(0.92, 0.08, 1, 0.03), side * 0.38, 1.76, 0.02, { lean: -side * 0.5 }), "#5fa3b8");
    shed.add("wood", put(board(1.24, 0.06, 0.62, 0.02), 0, 0.84, -0.05));
    // Its cable goes to the house.
    const cable = new Workbench("cable from a shed").add("felt", cord([[0.3, 1.34, 0.05], [0.05, 1.1, 0.1], [-0.22, 1.36, -0.1]], 0.022, 20), "#4a3a6a");
    const [house, walls, line, one, two, three] = await Promise.all([yellowDoor(), shed.glue(), cable.glue(), computer(false), computer(false), computer(false)]);
    return { front: house.front, pane: house.window, leaf: house.door, walls, line, body0: one.body, body1: two.body, body2: three.body, fan0: one.fan, fan1: two.fan, fan2: three.fan };
  },
  pose(stage, { front, pane, leaf, walls, line, ...rest }, time) {
    const lap = stage.lap(time, TRIES.every);
    const tries = triesHard(lap);
    const [home, away] = [-0.55, 0.6];
    const small = 0.76;
    for (const part of [front, pane]) lay(part, [home, 0, -0.45], {}, small);
    lay(leaf, [home + (HOUSE.door.x - HOUSE.door.wide / 2) * small, 0.06 * small, -0.45 + 0.35 * small], {}, small);
    shine(pane, 1.25 - tries * 1.2);
    pane.material.color.set("#ffd98a").multiplyScalar(1 - tries * 0.6);
    lay(walls, [away, 0, 0.1], {}, 0.8);
    lay(line, [0, 0, 0]);
    // The more they work, the more they shake.
    for (const [i, [x, y]] of ([[-0.24, 0.05], [0.24, 0.05], [0, 0.69]] as const).entries()) {
      const shakes = Math.sin(time * 31 + i * 2) * 0.014 * tries;
      const at = [away + x + shakes, y + Math.abs(shakes), 0.12] as const;
      lay(rest[`body${i as 0 | 1 | 2}`], at, {}, 0.44);
      lay(rest[`fan${i as 0 | 1 | 2}`], [at[0] - 0.08 * 0.44, at[1] + 0.37 * 0.44, at[2] + 0.325 * 0.44], { lean: -time * 2 - triedSoFar(lap) * 14 }, 0.44);
    }
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, TRIES.from, { every: TRIES.every, seed })) audio.creak(0.9, 0.5);
  },
});
const TRIES = { every: 3.4, from: 0.8, to: 2.2 };
const triesHard = ({ part }: Lap): number => smoothstep(TRIES.from, TRIES.from + 0.4, part) * (1 - smoothstep(TRIES.to, TRIES.to + 0.5, part));
/** About how many seconds they have tried hard for since the beginning. */
const triedSoFar = ({ lap, part }: Lap): number => lap * (TRIES.to - TRIES.from) + clamp(part - TRIES.from, 0, TRIES.to - TRIES.from);

/** The same computer, years later. There is nothing left for it to do, and it is fast asleep. */
export class ComputerAsleep extends Sight {
  protected readonly still = 1.6;
  private readonly machine: THREE.Group;
  private readonly blanket: THREE.Group;
  private readonly slippers: readonly THREE.Group[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const slipper = () => new Workbench("slipper").add("felt", ball(0.13, 0, 0.06, 0, [0.85, 0.55, 1.45]), "#ee8a7a").add("plush", ball(0.105, 0, 0.115, -0.07, [0.95, 0.45, 0.9]), "#fff6e8").add("felt", ball(0.05, 0, 0.14, 0.11), "#fff6e8").glue();
    const rug = new Workbench("rug for a computer").add("felt", put(turned(0.95, 0.95, 0.025, 36, 0.01), 0, 0.013, 0.12), "#f59bb0").add("felt", put(turned(0.7, 0.7, 0.03, 36, 0.01), 0, 0.016, 0.12), "#fff0e4");
    const [{ body, fan }, blanket, cap, floor, left, right] = await Promise.all([computer(true), tuckedBlanket(), nightcap(), rug.glue(), slipper(), slipper()]);
    return new ComputerAsleep(host, spot, { body, fan, blanket, cap, floor, slippers: [left, right] });
  }
  private constructor(host: SightHost, spot: Spot, { body, fan, blanket, cap, floor, slippers }: { body: THREE.Group; fan: THREE.Group; blanket: THREE.Group; cap: THREE.Group; floor: THREE.Group; slippers: THREE.Group[] }) {
    super(host, { ...spot, x: 1.75 });
    this.machine = new THREE.Group();
    cap.position.set(-0.05, 1.24, -0.02);
    cap.rotation.z = 0.1;
    cap.scale.setScalar(1.35);
    this.machine.add(body, fan, cap);
    [this.blanket, this.slippers] = [blanket, slippers];
    this.show(floor, this.machine, blanket, ...slippers);
  }
  protected pose(time: number): void {
    const breath = sway(time, 3.6);
    const { part } = lapAt(time, { every: 3.6, seed: this.seed });
    this.machine.scale.set(1 + breath * 0.03, 1 + breath * 0.055, 1 + breath * 0.03);
    this.machine.rotation.z = Math.sin((time / 7.2) * Math.PI * 2) * 0.045;
    this.blanket.scale.set(1 + breath * 0.055, 1 + breath * 0.055, 1 + breath * 0.075);
    for (const [i, slipper] of this.slippers.entries()) {
      // One foot dreams of running.
      const twitches = i ? Math.sin(clamp(part - 1.4, 0, 0.8) * Math.PI * 5) * 0.16 : 0;
      slipper.position.set((i ? 1 : -1) * 0.19, 0.03, 0.56);
      slipper.rotation.set(0, (i ? 1 : -1) * 0.2 + twitches, 0);
    }
  }
}
/** Round the whole of the lower box, to just under the screen, in folds. */
function tuckedBlanket(): Promise<THREE.Group> {
  const bench = new Workbench("tucked blanket");
  const outline = [[0.6, 0.02], [0.57, 0.1], [0.5, 0.45], [0.45, 0.72], [0.36, 0.8], [0.28, 0.8]].map(([x, y]) => new THREE.Vector2(x, y));
  const cloth = new THREE.LatheGeometry(outline, 60);
  const position = cloth.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const fold = 1 + 0.07 * Math.sin(Math.atan2(z, x) * 10) * (1 - y / 0.85);
    position.setXYZ(i, x * fold, y, z * fold * 0.92);
  }
  cloth.computeVertexNormals();
  bench.add("felt", plain(cloth, 0.5), "#7fb0e8");
  return bench.add("knit", plain(new THREE.TorusGeometry(0.42, 0.055, 8, 36).rotateX(Math.PI / 2).scale(1, 1, 0.92).translate(0, 0.75, 0)), "#fff6e8").glue();
}
/** It sits on the edge of a computer, and its end hangs over the side. */
function nightcap(): Promise<THREE.Group> {
  const bench = new Workbench("nightcap for a computer");
  bench.add("felt", plain(new THREE.ConeGeometry(0.2, 0.34, 18).translate(0, 0.2, 0)), "#7f9fe0").add("felt", put(turned(0.215, 0.215, 0.09, 20, 0.04), 0, 0.05, 0), "#fff6e8");
  return bench.add("felt", cord([[0, 0.3, 0], [0.1, 0.38, 0], [0.22, 0.32, 0.02], [0.27, 0.2, 0.03]], 0.055, 12), "#7f9fe0").add("felt", ball(0.075, 0.28, 0.13, 0.03), "#fff6e8").glue();
}
