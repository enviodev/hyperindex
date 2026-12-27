import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, glassMaterial, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Glow, glowing, scrapGlows, shine } from "./glow.ts";
import { type At, DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound, Sight, type SightHost, type Spot } from "./sight.ts";
import { HOUSE, yellowDoor } from "./yellow-door.ts";

// The winter of 2019: a little money that strangers passed on to strangers. Here it is a flame in a jam jar.

const between = (from: At, to: At, share: number, hop = 0): At => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share + Math.sin(share * Math.PI) * hop, from[2] + (to[2] - from[2]) * share];

interface Flame {
  jar: THREE.Group;
  outer: Glow;
}
/** It stands on y = 0. */
async function flameInAJar(): Promise<Flame> {
  const trim = new Workbench("jam jar").add("gloss", cutTorus(0.125, 0.022, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.34, 0), "#e8fbff").add("gloss", put(turned(0.15, 0.15, 0.03, 24, 0.01), 0, 0.015, 0), "#e8fbff").add("gloss", put(turned(0.07, 0.08, 0.07, 16, 0.015), 0, 0.06, 0), "#fff6df");
  // It is carried by a bow of wire.
  trim.add("gloss", cutTorus(0.13, 0.012, Math.PI).translate(0, 0.35, 0), "#c98d5c");
  const outline = [[0.14, 0.02], [0.155, 0.06], [0.155, 0.25], [0.125, 0.3], [0.125, 0.34]].map(([x, y]) => new THREE.Vector2(x, y));
  const drop = (radius: number, y: number) => new THREE.SphereGeometry(radius, 14, 12).applyMatrix4(new THREE.Matrix4().makeScale(1, 1.5, 1)).translate(0, y, 0);
  const [outer, inner] = [glowing(drop(0.085, 0.2), "#ff9a3d"), glowing(drop(0.048, 0.175), "#fff0a8")];
  outer.material.transparent = true;
  outer.material.opacity = 0.75;
  outer.renderOrder = 1;
  outer.add(inner);
  const jar = new THREE.Group().add(await trim.glue(), new THREE.Mesh(new THREE.LatheGeometry(outline, 28), glassMaterial()), outer);
  return { jar, outer };
}
function flicker({ outer }: Flame, time: number): void {
  const breath = Math.sin(time * 3.4) * 0.06 + Math.sin(time * 5.3) * 0.05;
  outer.scale.set(1 - breath * 0.5, 1 + breath, 1 - breath * 0.5);
  shine(outer, 1.6 + breath * 4);
}

const GIVES = 5.2;
/** Snow, and somebody who gives a flame to somebody they don't know. */
export const firstFlame = scene({
  still: 2.6,
  looksAt: 1,
  make: async () => {
    const drifts = new Workbench("snow on a quiet path");
    for (const [x, z, radius] of [[-0.75, -0.2, 0.36], [0.55, -0.35, 0.5], [0.1, -0.5, 0.4], [-0.3, 0.55, 0.18], [0.85, 0.3, 0.26]] as const) drifts.add("felt", ball(radius, x, 0.02, z, [1.2, 0.5, 1], 16), "#f8fbff");
    const cap = () => new Workbench("snow on somebody").add("felt", ball(0.17, 0, 0.42, 0, [1.15, 0.5, 1.1]), "#f8fbff").glue();
    const [snow, onOne, onOther, flame] = await Promise.all([drifts.glue(), cap(), cap(), flameInAJar()]);
    return { snow, onOne, onOther, jar: flame.jar, outer: flame.outer };
  },
  pose: (stage, { snow, onOne, onOther, jar, outer }, time) => {
    const { side } = stage;
    lay(snow, [0, 0, 0]);
    const part = time % GIVES;
    const over = smoothstep(1, 1.9, part), warm = smoothstep(2, 2.6, part), again = smoothstep(GIVES - 0.4, GIVES, part);
    const holds = (does: number) => ({ fore: 1.1 + does * 0.35, out: -0.15 });
    const giver: Person = { x: -side * 0.52, z: 0.2, size: 1.35, turn: side * 1.15, tilt: 0.08 * over * (1 - warm), nods: 0.12, color: DUCKS.hodler, arms: [holds(over * (1 - warm)), holds(over * (1 - warm))] };
    const taker: Person = { x: side * 0.56, z: 0.24, size: 1.2, turn: -side * 1.15, nods: 0.05 + warm * 0.2, y: Math.abs(Math.sin(warm * Math.PI)) * 0.05, color: DUCKS.newcomer, arms: [holds(over), holds(over)] };
    for (const [person, cap] of [[giver, onOne], [taker, onOther]] as const) {
      stage.person(person);
      stage.pin(cap, person, [0, 0.52, 0], { size: 1.05 });
    }
    lay(jar, between([-side * 0.14, 0.62, 0.4], [side * 0.18, 0.56, 0.42], over, 0.1), {}, 1.15 * (1 - again) * smoothstep(0, 0.3, part));
    flicker({ jar, outer }, time);
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1.9, GIVES)) audio.pop(0.7, 0.3);
  },
});

const HALLS = 6;
/** Metres from one duck to the next, and from the wagon to where they sit. */
const ROW = { apart: 3, count: 25, y: 0.72, x: 2.12, size: 1.05 };
const BEFORE = 4.4;
/** How many of them can be made out behind and ahead of the flame. */
const SHOWN = { behind: 2, ahead: 7 };
const IN_A_ROW = [DUCKS.bear, DUCKS.whale, DUCKS.bull, DUCKS.newcomer, DUCKS.crab, DUCKS.shill, DUCKS.hodler, DUCKS.moon, DUCKS.dog] as const;
/** Ducks on stools, one behind another, and the flame goes from each to the next as fast as the wagon does. */
export class FlameAlongTheRow extends Sight {
  protected readonly still = 1;
  private readonly flame: Flame;
  private readonly side: -1 | 1;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [stool, flame] = await Promise.all([new Workbench("stool in a row").add("wood", put(turned(0.44, 0.4, 0.09, 26, 0.03), 0, -0.05, 0)).add("wood", put(turned(0.07, 0.09, ROW.y - 0.09, 14, 0.02), 0, -(ROW.y + 0.09) / 2, 0)).add("wood", put(turned(0.24, 0.3, 0.06, 22, 0.02), 0, 0.03 - ROW.y, 0)).glue(), flameInAJar()]);
    return new FlameAlongTheRow(host, spot, stool, flame);
  }
  private constructor(host: SightHost, spot: Spot, stool: THREE.Group, flame: Flame) {
    // What is said about it is said in the middle of it, though it begins much earlier.
    const middle = HALLS / 2;
    super(host, { ...spot, hall: spot.hall + middle, into: (spot.into ?? 0) - middle * 13, x: 0, turn: 0 });
    [this.side, this.flame] = [spot.side, flame];
    const { geometry, material } = stool.children[0] as THREE.Mesh;
    const stools = new THREE.InstancedMesh(geometry, material, ROW.count);
    stools.frustumCulled = false;
    stools.name = stool.name;
    const at = new THREE.Matrix4();
    for (let i = 0; i < ROW.count; i++) stools.setMatrixAt(i, at.makeTranslation(this.side * ROW.x, ROW.y, -i * ROW.apart));
    this.show(stools, flame.jar);
  }
  protected override get length(): number {
    return (ROW.count - 1) * ROW.apart;
  }
  protected pose(time: number): void {
    const { side, flame, host, group } = this;
    const { reducedMotion } = host.services.gfx;
    // Whoever wants no motion sees it with one of them, until it is behind them.
    const along = reducedMotion ? 1 : clamp((BEFORE - this.ahead) / ROW.apart, 0, ROW.count - 1);
    const from = Math.min(Math.floor(along), ROW.count - 2);
    const goes = smoothstep(0.45, 0.95, along - from);
    for (let i = Math.max(0, from - SHOWN.behind); i < Math.min(ROW.count, from + SHOWN.ahead); i++) {
      // The two that pass it on turn to each other, and whoever has it holds it up.
      const has = i === from ? 1 - goes : i === from + 1 ? goes : 0;
      const turns = i === from ? goes : i === from + 1 ? 1 - goes : 0;
      const looks = i <= from ? -1 : 1;
      const holds = { fore: 0.5 + Math.max(has, turns) * 1, out: -0.1 };
      host.people.draw({ x: side * ROW.x, y: ROW.y, stretch: reducedMotion ? 0 : Math.max(0, Math.sin(time * 2.2 - i)) ** 8 * 0.05, z: group.position.z - i * ROW.apart, size: ROW.size, turn: -side * (Math.PI / 2 + looks * turns * -0.7), looks: side * looks * -0.35 * (1 - has), arms: [holds, holds], color: IN_A_ROW[i % IN_A_ROW.length]! });
    }
    const near = (i: number, towards: number): At => [side * (ROW.x - 0.42), ROW.y + 0.36, -i * ROW.apart + towards];
    lay(flame.jar, between(near(from, -goes * 0.35), near(from + 1, (1 - goes) * 0.35), goes, 0.5), { turn: along * 2 }, 1.1);
    flicker(flame, time);
    this.point.copy(flame.jar.position).add(group.position).setY(ROW.y + 0.55);
  }
  override dispose(): void {
    super.dispose();
    scrapGlows(this.group);
  }
}

const POT = { radius: 0.4, y: 0.34 };
const LADLES = 3.8;
/** Where it ended: a pot of soup on that flame, before the house with the yellow door. */
export const soupAtLast = scene({
  still: 2.2,
  looksAt: 1,
  make: async () => {
    const pot = new Workbench("pot of soup").add("gloss", put(turned(POT.radius, POT.radius * 0.88, 0.42, 30, 0.05), 0, POT.y + 0.21, 0), "#4a82bd").add("gloss", cutTorus(POT.radius, 0.03, Math.PI * 2).rotateX(Math.PI / 2).translate(0, POT.y + 0.42, 0), "#ffffff");
    pot.add("gloss", put(turned(POT.radius - 0.03, POT.radius - 0.03, 0.02, 30, 0.004), 0, POT.y + 0.42, 0), "#f08a3c");
    for (let i = 0; i < 7; i++) pot.add("felt", ball(0.055, Math.sin(i * 2.4) * 0.09 * Math.sqrt(i), POT.y + 0.435, Math.cos(i * 2.4) * 0.09 * Math.sqrt(i), [1, 0.5, 1], 10), i % 2 ? "#ffd76e" : "#7cbf6a");
    for (const side of [-1, 1]) pot.add("gloss", cutTorus(0.075, 0.025, Math.PI * 2).translate(side * (POT.radius + 0.06), POT.y + 0.3, 0), "#ffffff");
    for (let i = 0; i < 3; i++) pot.add("wood", put(turned(0.035, 0.04, 0.4, 10, 0.01), 0, 0.17, 0.3, { tilt: -0.2 }).rotateY((i * Math.PI * 2) / 3));
    const spoon = new Workbench("ladle").add("wood", put(turned(0.024, 0.024, 0.62, 10, 0.008), 0, 0.33, 0)).add("wood", ball(0.1, 0, 0, 0.02, [1, 0.62, 1]));
    const bowl = new Workbench("bowl of soup").add("gloss", put(turned(0.17, 0.09, 0.13, 24, 0.02), 0, 0, 0), "#fff6df").add("gloss", put(turned(0.145, 0.145, 0.01, 22, 0.003), 0, 0.062, 0), "#f08a3c");
    const letter = new Workbench("envelope with a yellow stamp").add("paper", put(board(0.42, 0.28, 0.02, 0.006), 0, 0, 0), "#fff6df").add("gloss", put(board(0.09, 0.1, 0.012, 0.003), 0.14, 0.07, 0.012), "#ffc62e");
    const [house, stew, ladle, plate, envelope, flame] = await Promise.all([yellowDoor(), pot.glue(), spoon.glue(), bowl.glue(), letter.glue(), flameInAJar()]);
    const { mesh } = new Label([{ text: "INES", size: 74 }], 0.2, 0.08, { background: "#fff6df", ink: "#4a3a6a" }, 0.05);
    mesh.position.set(-0.06, -0.04, 0.014);
    envelope.add(mesh);
    house.front.add(house.door, house.window);
    return { house: house.front, window: house.window, door: house.door, stew, ladle, plate, envelope, jar: flame.jar, outer: flame.outer };
  },
  pose: (stage, { house, window, door, stew, ladle, plate, envelope, jar, outer }, time) => {
    const { side } = stage;
    lay(house, [side * 0.1, 0, -1.05]);
    door.rotation.y = -2.1;
    shine(window, 1.1);
    lay(envelope, [side * 0.1 + HOUSE.window.x, HOUSE.window.y - 0.02, -0.62], { lean: 0.06 }, 1.05);
    const potX = side * 0.12;
    lay(stew, [potX, 0, 0.24]);
    lay(jar, [potX, 0, 0.24], {}, 1.05);
    flicker({ jar, outer }, time);
    const part = time % LADLES;
    const lifts = smoothstep(0.5, 1.1, part) * (1 - smoothstep(2.6, 3.2, part)), over = smoothstep(1.1, 1.8, part) * (1 - smoothstep(2.4, 3, part));
    const cook: Person = { x: side * 0.76, z: 0.08, size: 1.4, turn: -side * 0.8, tilt: 0.06, looks: -side * 0.1, nods: 0.18, color: DUCKS.newcomer, arms: [{ fore: 1.15 + lifts * 0.35, out: 0.05 }, { fore: 1.15 + lifts * 0.35, out: 0.05 }] };
    const eats = Math.sin(clamp((part - 2.6) / 1, 0, 1) * Math.PI);
    const guest: Person = { x: -side * 0.38, z: 0.42, size: 1.0, turn: side * 0.85, looks: -side * 0.2, nods: -0.12 + eats * 0.15, stretch: over * 0.04, color: DUCKS.dog, arms: [{ fore: 1.35 + eats * 0.3, out: -0.25 }, { fore: 1.35 + eats * 0.3, out: -0.25 }] };
    for (const person of [cook, guest]) stage.person(person);
    stage.pin(plate, guest, [0, 0.42 + eats * 0.1, 0.3], { tilt: -eats * 0.35 });
    lay(ladle, between([potX + side * Math.sin(time * 3) * 0.08 * (1 - lifts), 0.74 + lifts * 0.22, 0.26], [-side * 0.24, 0.74, 0.5], over, 0.08), { lean: -side * 0.45 });
  },
});
