import * as THREE from "three";
import { clamp, Random, smoothstep } from "../../engine/math.ts";
import type { Person } from "../rooms/people.ts";
import { board, glassMaterial, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Glow, glowing, scrapGlows, shine } from "./glow.ts";
import { longArm } from "./long-arm.ts";
import { type At, BROWN_WOOD, COATS, CREAM_WOOD, HONEY_WOOD, lay, scene } from "./scene.ts";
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
  const breath = Math.sin(time * 9) * 0.06 + Math.sin(time * 14.3) * 0.05;
  outer.scale.set(1 - breath * 0.5, 1 + breath, 1 - breath * 0.5);
  shine(outer, 1.6 + breath * 4);
}

const GIVES = 5.2;
/** Snow, and somebody who gives a flame to a hand that he has never seen. */
export const firstFlame = scene({
  still: 2.6,
  looksAt: 1,
  make: async () => {
    const drifts = new Workbench("snow on a quiet path");
    for (const [x, z, radius] of [[-0.75, -0.2, 0.36], [0.55, -0.35, 0.5], [0.1, -0.5, 0.4], [-0.3, 0.55, 0.18], [0.85, 0.3, 0.26]] as const) drifts.add("felt", ball(radius, x, 0.02, z, [1.2, 0.5, 1], 16), "#f8fbff");
    const cap = new Workbench("snow on somebody").add("felt", ball(0.17, 0, 0.4, 0, [1.15, 0.5, 1.1]), "#f8fbff");
    const scarf = new Workbench("scarf").add("felt", cutTorus(0.17, 0.055, Math.PI * 2).rotateX(Math.PI / 2), "#e2604e").add("felt", put(board(0.09, 0.26, 0.05, 0.02), 0.09, -0.13, 0.19, { lean: 0.1 }), "#e2604e");
    const [snow, onHead, wool, arm, flame] = await Promise.all([drifts.glue(), cap.glue(), scarf.glue(), longArm("#4a82bd", "#fff0d8"), flameInAJar()]);
    return { snow, onHead, wool, arm, jar: flame.jar, outer: flame.outer };
  },
  pose: (stage, { snow, onHead, wool, arm, jar, outer }, time) => {
    const { side } = stage;
    lay(snow, [0, 0, 0]);
    const part = time % GIVES;
    const comes = smoothstep(0.2, 1, part), over = smoothstep(1.2, 2, part), leaves = smoothstep(3, 4, part), again = smoothstep(GIVES - 0.4, GIVES, part);
    const giver: Person = { x: -side * 0.5, z: 0.2, size: 1.42, turn: side * 0.85, tilt: 0.07 * over * (1 - leaves), looks: side * 0.15, nods: 0.1 + 0.12 * over * (1 - leaves), color: COATS.teal, wood: HONEY_WOOD, arms: [{ fore: 1.2 + over * 0.25 - leaves * 0.6, out: -0.15 }, { fore: 1.2 + over * 0.25 - leaves * 0.6, out: -0.15 }] };
    stage.person(giver);
    stage.pin(onHead, giver, [0, 0.52, 0], { size: 1.05 });
    stage.pin(wool, giver, [0, 0.53, 0]);
    const palm = between([side * 1.45, 0.92, 0.2], [side * 0.34, 0.86, 0.36], comes * (1 - leaves));
    lay(arm, palm, { turn: -side * (Math.PI / 2 - 0.1) });
    const held: At = [-side * 0.06, 0.8, 0.52];
    lay(jar, leaves > 0 ? [palm[0], palm[1], palm[2]] : between(held, palm, over, 0.1), {}, 1.15 * (1 - again) * (part < 0.3 ? smoothstep(0, 0.3, part) : 1));
    flicker({ jar, outer }, time);
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 2, GIVES)) audio.pop(0.7, 0.3);
  },
});

const HALLS = 6;
/** Metres from one hand to the next, and from the wagon to where the flame is. */
const HANDS = { apart: 3, count: 25, y: 1.15, x: 1.5, wall: 2.9 };
const BEFORE = 4.4;
const SLEEVES = ["#e2604e", "#4a82bd", "#5fa364", "#f2b93c", "#f0909c", "#3f9f9a", "#a58ad0"] as const;
/** Only hands, out of the wall, one behind another, and the flame goes from each to the next as fast as the wagon does. */
export class FlameInTheWall extends Sight {
  protected readonly still = 1;
  protected override readonly pace = 0.7;
  private readonly arms: THREE.InstancedMesh;
  private readonly flame: Flame;
  private readonly side: -1 | 1;
  private readonly at = new THREE.Matrix4();
  private readonly tall: readonly number[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [arm, hole, flame] = await Promise.all([longArm("#ffffff", "#ffe2bd"), new Workbench("hole in a wall for an arm").add("felt", put(turned(0.25, 0.25, 0.03, 24, 0.008), 0, 0, 0, { tilt: Math.PI / 2 }), "#584a72").add("gloss", cutTorus(0.25, 0.05, Math.PI * 2), "#fff6e8").glue(), flameInAJar()]);
    return new FlameInTheWall(host, spot, arm, hole, flame);
  }
  private constructor(host: SightHost, spot: Spot, arm: THREE.Group, hole: THREE.Group, flame: Flame) {
    // What is said about it is said in the middle of it, though it begins much earlier.
    const middle = HALLS / 2;
    super(host, { ...spot, hall: spot.hall + middle, into: (spot.into ?? 0) - middle * 13, x: 0, turn: 0 });
    [this.side, this.flame] = [spot.side, flame];
    const random = new Random("hands in a wall");
    this.tall = Array.from({ length: HANDS.count }, () => random.range(-0.16, 0.16));
    const many = (group: THREE.Group) => {
      const { geometry, material } = group.children[0] as THREE.Mesh;
      const mesh = new THREE.InstancedMesh(geometry, material, HANDS.count);
      mesh.frustumCulled = false;
      return mesh;
    };
    this.arms = many(arm);
    // The sleeves take the colour of each arm, and the hands keep theirs.
    const own = this.arms.geometry.getAttribute("aOwn");
    for (let i = 0; i < own.count; i++) if (own.getX(i) === 1 && own.getY(i) === 1 && own.getZ(i) === 1) own.setW(i, 1);
    const holes = many(hole);
    for (let i = 0; i < HANDS.count; i++) {
      this.arms.setColorAt(i, new THREE.Color(SLEEVES[(i * 3) % SLEEVES.length]));
      holes.setMatrixAt(i, this.at.makeRotationY(-this.side * (Math.PI / 2)).setPosition(this.side * HANDS.wall, HANDS.y + this.tall[i]! - 0.04, -i * HANDS.apart));
    }
    this.show(this.arms, holes, flame.jar);
  }
  protected override get length(): number {
    return (HANDS.count - 1) * HANDS.apart;
  }
  override update(dt: number): void {
    super.update(dt);
    const { host, ahead, length } = this;
    const goesAlong = !host.fast && ahead < 0 && ahead > -length;
    if (goesAlong) host.brakes.set("flame in the wall", this.pace);
    else host.brakes.delete("flame in the wall");
  }
  protected pose(time: number): void {
    const { side, tall, flame, host } = this;
    const { reducedMotion } = host.services.gfx;
    // Whoever wants no motion sees it in one hand, until it is behind them.
    const along = reducedMotion ? 1 : clamp((BEFORE - this.ahead) / HANDS.apart, 0, HANDS.count - 1);
    const from = Math.min(Math.floor(along), HANDS.count - 2);
    const goes = smoothstep(0.45, 0.95, along - from);
    const palmOf = (i: number): At => {
      const near = 1 - smoothstep(0.7, 2.4, Math.abs(i - along));
      return [side * (HANDS.x + (1 - near) * 0.75 + Math.sin(time * 1.7 + i * 2) * 0.03), HANDS.y + tall[i]!, -i * HANDS.apart];
    };
    for (let i = 0; i < HANDS.count; i++) {
      const [x, y, z] = palmOf(i);
      // The two that pass it on lean towards each other.
      const leans = i === from ? goes : i === from + 1 ? goes - 1 : 0;
      this.arms.setMatrixAt(i, this.at.makeRotationY(-side * (Math.PI / 2 + leans * 0.35)).setPosition(x, y, z - leans * 0.35));
    }
    this.arms.instanceMatrix.needsUpdate = true;
    const [a, b] = [palmOf(from), palmOf(from + 1)];
    lay(flame.jar, between([a[0], a[1], a[2] - goes * 0.35], [b[0], b[1], b[2] + (1 - goes) * 0.35], goes, 0.42), { turn: along * 2 }, 1.15);
    flicker(flame, time);
    this.point.copy(flame.jar.position).add(this.group.position).setY(HANDS.y + 0.2);
  }
  override dispose(): void {
    this.host.brakes.delete("flame in the wall");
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
    door.rotation.y = -2.75;
    shine(window, 1.1);
    lay(envelope, [side * 0.1 + HOUSE.window.x, HOUSE.window.y - 0.02, -0.62], { lean: 0.06 }, 1.05);
    const potX = side * 0.12;
    lay(stew, [potX, 0, 0.24]);
    lay(jar, [potX, 0, 0.24], {}, 1.05);
    flicker({ jar, outer }, time);
    const part = time % LADLES;
    const lifts = smoothstep(0.5, 1.1, part) * (1 - smoothstep(2.6, 3.2, part)), over = smoothstep(1.1, 1.8, part) * (1 - smoothstep(2.4, 3, part));
    const mother: Person = { x: side * 0.76, z: 0.08, size: 1.4, turn: -side * 0.8, tilt: 0.06, looks: -side * 0.1, nods: 0.18, color: COATS.pink, wood: BROWN_WOOD, arms: [{ fore: 1.15 + lifts * 0.35, out: 0.05 }, { fore: 1.15 + lifts * 0.35, out: 0.05 }] };
    const eats = Math.sin(clamp((part - 2.6) / 1, 0, 1) * Math.PI);
    const child: Person = { x: -side * 0.52, z: 0.42, size: 1.0, turn: side * 0.85, looks: -side * 0.2, nods: -0.12 + eats * 0.15, stretch: over * 0.04, color: COATS.yellow, wood: CREAM_WOOD, arms: [{ fore: 1.35 + eats * 0.3, out: -0.25 }, { fore: 1.35 + eats * 0.3, out: -0.25 }] };
    for (const person of [mother, child]) stage.person(person);
    stage.pin(plate, child, [0, 0.42 + eats * 0.1, 0.3], { tilt: -eats * 0.35 });
    lay(ladle, between([potX + side * Math.sin(time * 3) * 0.08 * (1 - lifts), 0.74 + lifts * 0.22, 0.26], [-side * 0.24, 0.74, 0.5], over, 0.08), { lean: -side * 0.45 });
  },
});
