import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { board, cord, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People, springs } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { ball, cutTorus } from "./shapes.ts";
import { nightcap } from "./sleeping-coin.ts";
import { comesRound, Sight, type SightHost, type Spot, sway } from "./sight.ts";

/** Seconds from one coin that it has worked for to the next. */
const EVERY = 3.4;
const OUT = 1.2;
const RADIUS = 0.14;
const LINE = { y: 1.42, from: 0.05, to: 1.02 };
const SOCKS = ["#ee8a7a", "#8fd0bd", "#f7cf7a"] as const;
const [COAT, FACE] = colors(["#ee8a7a", "#ffe2bd"]) as [THREE.Color, THREE.Color];
const CREAM = "#fbecd0";
const PEACH = "#f7b48c";

/** A computer like the one at home, on a stool. A slow fan is all of its front. */
async function computer(isOff: boolean): Promise<{ body: THREE.Group; fan: THREE.Group }> {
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
function sock(color: string): Promise<THREE.Group> {
  const bench = new Workbench(`sock ${color}`);
  bench.add("knit", put(board(0.13, 0.27, 0.075, 0.035), 0, -0.14, 0), color).add("knit", ball(0.085, 0.06, -0.28, 0, [1.5, 0.85, 0.5]), color);
  bench.add("knit", put(board(0.15, 0.07, 0.09, 0.03), 0, -0.04, 0), "#fff6e8");
  return bench.add("wood", put(board(0.035, 0.11, 0.05, 0.012), 0, 0.01, 0.02)).glue();
}

/** It works for coins at home, and gets so warm that the washing dries over it. Sometimes somebody has to fan it. */
export class HomeComputer extends Sight {
  protected readonly still = OUT + 1.5;
  private readonly fan: THREE.Group;
  private readonly socks: readonly THREE.Group[];
  private readonly coin: THREE.Group;
  private readonly people: People | null;
  private readonly paperFan: THREE.Group | null;
  private readonly side: number;
  private readonly at = new THREE.Matrix4();

  static load(host: SightHost, spot: Spot): Promise<Sight> {
    return HomeComputer.make(host, spot, false);
  }
  /** Somebody was called out of bed for it, and has put a hard hat on over the nightcap. */
  static loadWithMiner(host: SightHost, spot: Spot): Promise<Sight> {
    return HomeComputer.make(host, spot, true);
  }
  private static async make(host: SightHost, spot: Spot, hasMiner: boolean): Promise<Sight> {
    const [{ body, fan }, stand, earned, ...socks] = await Promise.all([computer(false), washingLine(spot.side), coin("bitcoin", RADIUS), ...SOCKS.map(sock)]);
    const people = hasMiner ? await People.load(["hardHat", "nightcap"], { isPlain: host.services.gfx.quality === "low" }) : null;
    return new HomeComputer(host, spot, { body, fan, stand, earned, socks, people, paperFan: hasMiner ? await foldedFan() : null });
  }
  private constructor(host: SightHost, spot: Spot, { body, fan, stand, earned, socks, people, paperFan }: { body: THREE.Group; fan: THREE.Group; stand: THREE.Group; earned: THREE.Group; socks: THREE.Group[]; people: People | null; paperFan: THREE.Group | null }) {
    super(host, { ...spot, x: 1.72, turn: 0.3 });
    [this.fan, this.socks, this.coin, this.people, this.paperFan, this.side] = [fan, socks, earned, people, paperFan, spot.side];
    const machine = new THREE.Group();
    machine.add(body, fan);
    this.show(machine, stand, earned, ...socks);
    if (people) this.group.add(people.group);
    if (paperFan) this.show(paperFan);
  }
  protected pose(time: number): void {
    const { side } = this;
    this.fan.rotation.z = -time * 2.4;
    for (const [i, each] of this.socks.entries()) {
      const share = (i + 0.75) / (this.socks.length + 0.5);
      const sag = 0.07 * Math.sin(share * Math.PI);
      each.position.set(side * (LINE.from + (LINE.to - LINE.from) * share), LINE.y - sag, 0.1);
      // Warm air comes up from under them.
      each.rotation.set(-0.25 - 0.3 * sway(time + i * 0.4, 2.3), 0, side * (0.06 + 0.1 * Math.sin(time * 1.7 + i)));
    }
    const part = time % EVERY;
    const age = part - OUT;
    const flies = clamp(age / 0.4, 0, 1);
    this.coin.visible = age > 0 && part < EVERY - 0.05;
    const stands = springs(clamp((age - 0.4) / 0.5, 0, 1));
    this.coin.position.set(0.26, 0.42 * (1 - flies ** 2) + (RADIUS + 0.02) * flies ** 2 + Math.sin(flies * Math.PI) * 0.12, 0.3 + flies * 0.32);
    this.coin.rotation.set(0, (1 - flies) * 1.4, (1 - stands) * 0.5 * flies);
    this.coin.scale.setScalar(smoothstep(-0.02, 0.1, age) * (1 - smoothstep(EVERY - OUT - 0.4, EVERY - OUT - 0.1, age)) + 0.001);
    if (this.people && this.paperFan) this.miner(this.people, this.paperFan, time);
  }
  private miner(people: People, paperFan: THREE.Group, time: number): void {
    // Two strokes up and down, and a rest for his arm.
    const fans = Math.sin(time * 5) * smoothstep(0, 0.4, time % 4) * (1 - smoothstep(2.6, 3, time % 4));
    const x = -this.side * 0.2;
    people.begin();
    const head = people.draw({ x: -this.side * 0.62, z: 0.62, size: 0.92, turn: this.side * 2.2, tilt: 0, looks: -this.side * 0.9 * smoothstep(3, 3.3, time % 4), nods: 0.05 + fans * 0.04, color: COAT, wood: FACE }).clone();
    people.wear("nightcap", head, NIGHTCAP);
    people.wear("hardHat", head.multiply(posed(this.at, 0, 0.09, 0)));
    people.end();
    paperFan.position.set(x - this.side * 0.12, 0.42, 0.62);
    paperFan.rotation.set(0.3, this.side * 0.9, -this.side * (0.5 + fans * 0.45));
  }
  protected override sounds(before: number, time: number): void {
    if (comesRound(before, time, OUT + 0.4, EVERY)) this.host.services.audio.pop(1.5, 0.35);
  }
  override dispose(): void {
    // Its shapes are everybody's.
    this.people?.group.removeFromParent();
    this.people?.dispose();
    super.dispose();
  }
}
const [NIGHTCAP] = colors(["#7f9fe0"]) as [THREE.Color];

/** From the top of the computer to a post, on the side of the wall. */
function washingLine(side: number): Promise<THREE.Group> {
  const bench = new Workbench("washing line");
  bench.add("wood", put(turned(0.045, 0.05, 1.5, 14, 0.02), side * 1.05, 0.75, 0.1)).add("paint", ball(0.08, side * 1.05, 1.52, 0.1), PAINT.red, 0).add("wood", put(turned(0.17, 0.2, 0.08, 20, 0.03), side * 1.05, 0.04, 0.1));
  bench.add("wood", put(turned(0.04, 0.04, 0.3, 12, 0.015), side * -0.02, 1.36, 0.1)).add("paint", ball(0.06, side * -0.02, 1.52, 0.1), PAINT.red, 0);
  const middle = (LINE.from + LINE.to) / 2;
  return bench.add("felt", cord([[side * -0.02, 1.44, 0.1], [side * middle, LINE.y - 0.05, 0.1], [side * 1.05, 1.44, 0.1]], 0.014, 16), "#fff6e8").glue();
}
/** Out of folded paper, for waving. Its handle is at the origin. */
function foldedFan(): Promise<THREE.Group> {
  const bench = new Workbench("folded fan");
  for (let i = 0; i < 7; i++) bench.add("paper", put(board(0.1, 0.36, 0.012, 0.004), 0, 0.23, (i % 2) * 0.014).rotateZ((i - 3) * 0.23), i % 2 ? "#ffd3dc" : "#fff6e8");
  return bench.add("wood", put(board(0.05, 0.14, 0.04, 0.015), 0, 0, 0)).glue();
}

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
    this.machine.scale.set(1 + breath * 0.03, 1 + breath * 0.055, 1 + breath * 0.03);
    this.machine.rotation.z = Math.sin((time / 7.2) * Math.PI * 2) * 0.045;
    this.blanket.scale.set(1 + breath * 0.055, 1 + breath * 0.055, 1 + breath * 0.075);
    for (const [i, slipper] of this.slippers.entries()) {
      // One foot dreams of running.
      const twitches = i ? Math.sin(clamp((time % 3.6) - 1.4, 0, 0.8) * Math.PI * 5) * 0.16 : 0;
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
