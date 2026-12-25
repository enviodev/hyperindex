import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import { board, Label, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { ball, smallRobot } from "./shapes.ts";
import { comesRound, Sight, type SightHost, type Spot, sway } from "./sight.ts";

// The second half of the ride of today: whoever wears a bowler has come to stay, and is serious about it.

const SUITS = colors(["#9db4ff", "#c9a6f5", "#8fd6dc", "#f7a8c4"]);
const FACES = colors(["#ffe2bd", "#ffd0a0", "#fff6e6", "#fbd3a8"]);
const BOWLER = new THREE.Color("#a67fc8");
const TOMATO = "#e2523f";

/** The people of a sight, who all wear the same hat. */
abstract class GrownUps extends Sight {
  protected readonly people: People;
  protected constructor(host: SightHost, spot: Spot, people: People) {
    super(host, spot);
    this.people = people;
    this.group.add(people.group);
  }
  protected static gather(host: SightHost): Promise<People> {
    return People.load(["bowler", "bond"], { isPlain: host.services.gfx.quality === "low" });
  }
  protected person(i: number, where: Omit<Parameters<People["draw"]>[0], "color" | "wood">): void {
    this.people.wear("bowler", this.people.draw({ ...where, color: SUITS[i % SUITS.length]!, wood: FACES[i % FACES.length]! }), BOWLER);
  }
  override dispose(): void {
    // What people are made of is everybody's.
    this.people.group.removeFromParent();
    this.people.dispose();
    super.dispose();
  }
}

/** The coin that had a nightcap has a bowler now, and a box with a cushion. Two gentlemen bow to it, one after the other. */
export class NicerBox extends GrownUps {
  protected readonly still = 2.2;
  private readonly lid: THREE.Group;
  private readonly coin: THREE.Group;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [people, box, lid, prized, hat] = await Promise.all([GrownUps.gather(host), jewelBox(), jewelLid(), coin("bitcoin", 0.3), bowlerForACoin()]);
    return new NicerBox(host, spot, people, { box, lid, prized, hat });
  }
  private constructor(host: SightHost, spot: Spot, people: People, { box, lid, prized, hat }: Record<"box" | "lid" | "prized" | "hat", THREE.Group>) {
    super(host, { ...spot, x: 1.75, turn: 0.3 }, people);
    hat.position.y = 0.255;
    prized.add(hat);
    lid.position.set(0, 0.98, -0.3);
    [this.lid, this.coin] = [lid, prized];
    this.show(box, lid, prized);
  }
  protected pose(time: number): void {
    this.lid.rotation.x = -1.15 - sway(time, 5) * 0.08;
    this.coin.position.set(0, 1.27, 0.02);
    // It lets itself be looked at from both sides.
    this.coin.rotation.set(-0.1, Math.sin(time * 1.1) * 0.45, 0);
    this.people.begin();
    for (const side of [-1, 1]) {
      const bows = sway(time + (side > 0 ? 1.7 : 0), 3.4) ** 2;
      this.person(side + 1, { x: side * 0.68, z: 0.42, size: 0.95, turn: -side * 1.75, tilt: bows * 0.42, looks: side * 0.5 * (1 - bows), nods: bows * 0.25 });
    }
    this.people.end();
  }
}
function jewelBox(): Promise<THREE.Group> {
  const bench = new Workbench("nicer box");
  bench.add("paint", put(turned(0.2, 0.34, 0.5, 24, 0.05), 0, 0.27, 0), PAINT.cream, 0).add("paint", put(turned(0.4, 0.4, 0.08, 28, 0.03), 0, 0.05, 0), "#7a5a92", 0);
  bench.add("gold", put(board(0.92, 0.08, 0.68, 0.035), 0, 0.55, 0), "#f7cf7a").add("velvet", put(board(0.86, 0.38, 0.62, 0.06), 0, 0.77, 0), "#8a5aa8").add("gold", put(board(0.92, 0.07, 0.68, 0.03), 0, 0.95, 0), "#f7cf7a");
  return bench.add("plush", ball(0.36, 0, 0.99, 0.02, [1.05, 0.28, 0.75], 20), "#ffe9f0").glue();
}
/** Its hinge is at the origin, and it reaches forward to +z. */
function jewelLid(): Promise<THREE.Group> {
  return new Workbench("lid of a nicer box").add("velvet", put(board(0.86, 0.16, 0.62, 0.06), 0, 0.09, 0.31), "#8a5aa8").add("gold", put(board(0.92, 0.06, 0.68, 0.025), 0, 0.02, 0.31), "#f7cf7a").add("plush", put(board(0.74, 0.05, 0.5, 0.02), 0, -0.015, 0.31), "#ffe9f0").glue();
}
function bowlerForACoin(): Promise<THREE.Group> {
  return new Workbench("bowler for a coin").add("felt", plain(new THREE.SphereGeometry(0.15, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 1.05, 1).translate(0, 0.02, 0)), "#7a5a92").add("felt", put(turned(0.155, 0.155, 0.05, 22, 0.015), 0, 0.045, 0), "#ee8a7a").add("felt", put(turned(0.22, 0.22, 0.04, 26, 0.018), 0, 0.015, 0), "#7a5a92").glue();
}

const CARPET = { from: -4.6, to: 3.4, width: 0.86, thick: 0.02 };
/** Seconds it takes them, and then they stand there, and are very pleased. */
const WALK = { from: 0.4, to: 6.4 };
const REEL = { full: 0.27, empty: 0.11 };
/** The carpet unrolls before two gentlemen, who carry the smallest and dullest paper there is on a cushion. Everybody nods. */
export class BondOnACushion extends GrownUps {
  protected readonly still = 4.6;
  private readonly carpet: THREE.Group;
  private readonly reel: THREE.Group;
  private readonly side: number;
  private readonly at = new THREE.Matrix4();
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const { width, thick } = CARPET;
    const carpet = new Workbench("red carpet").add("rug", put(board(width, thick, 1, 0.006), 0, thick / 2, 0.5), "#ef6a58");
    for (const side of [-1, 1]) carpet.add("rug", put(board(0.07, thick, 1, 0.006), side * (width / 2 - 0.08), thick / 2 + 0.004, 0.5), "#f7cf7a");
    const reel = new Workbench("rest of the red carpet").add("rug", put(turned(1, 1, width + 0.01, 28, 0.06), 0, 0, 0, { lean: Math.PI / 2 }), "#ef6a58");
    for (const side of [-1, 1]) reel.add("rug", put(turned(0.45, 0.45, 0.05, 20, 0.02), side * (width / 2), 0, 0, { lean: Math.PI / 2 }), "#f7cf7a");
    const [people, along, rest] = await Promise.all([GrownUps.gather(host), carpet.glue(), reel.glue()]);
    return new BondOnACushion(host, spot, people, along, rest);
  }
  private constructor(host: SightHost, spot: Spot, people: People, carpet: THREE.Group, reel: THREE.Group) {
    super(host, { ...spot, into: 7, x: 1.5, turn: 0 }, people);
    [this.carpet, this.reel, this.side] = [carpet, reel, spot.side];
    this.show(carpet, reel);
  }
  protected pose(time: number): void {
    const { people, side } = this;
    const share = clamp((time - WALK.from) / (WALK.to - WALK.from), 0, 1);
    const end = CARPET.from + 2.4 + (CARPET.to - CARPET.from - 2.4) * share;
    this.carpet.position.z = CARPET.from;
    this.carpet.scale.z = end - CARPET.from;
    const radius = Math.sqrt(REEL.full ** 2 + (REEL.empty ** 2 - REEL.full ** 2) * share);
    this.reel.position.set(0, radius, end);
    this.reel.scale.set(1, radius, radius);
    this.reel.rotation.x = share * 16;
    const isWalking = share > 0 && share < 1 ? 1 : 0;
    const front = end - 0.75;
    people.begin();
    // Side by side, with what matters before them.
    for (const [i, x] of [-0.23, 0.23].entries()) {
      const step = time * 7 + i * Math.PI;
      this.person(i, { x, y: CARPET.thick + Math.abs(Math.sin(step)) * 0.05 * isWalking, z: front - 0.42, size: 1, turn: 0, lean: Math.sin(step) * 0.05 * isWalking, looks: -Math.sign(x) * 0.25, nods: 0.16 });
    }
    people.wear("bond", posed(this.at, 0, 0.5 + Math.sin(time * 7) * 0.012 * isWalking, front, { size: 1.5 }));
    // Along the wall, each as it comes by.
    for (const [i, z] of [-0.9, 0.6, 2.1].entries()) {
      const near = Math.max(0, 1 - Math.abs(front - 0.3 - z) / 1.1);
      this.person(i + 2, { x: side * 0.82, z, size: 0.86, turn: -side * 1.1, tilt: near * 0.4, nods: near * 0.35 });
    }
    people.end();
  }
}

const CRUMBS_EVERY = 3.6;
const PAID = 1.5;
/** A robot buys one crumb of something, and pays with one crumb of a coin. The bill is as long as the shop. */
export class CrumbTill extends Sight {
  protected readonly still = 2.8;
  private readonly robot: THREE.Group;
  private readonly crumb: THREE.Group;
  private readonly bill: THREE.Group;
  private readonly bell: THREE.Group;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const bill = new Workbench("bill for a crumb").add("paper", put(board(0.24, 1, 0.012, 0.004), 0, -0.5, 0), "#fffdf4");
    for (let i = 0; i < 11; i++) bill.add("paper", put(board(i % 3 ? 0.16 : 0.1, 0.022, 0.016, 0.004), i % 3 ? 0 : -0.03, -0.06 - i * 0.085, 0), "#9a86c8");
    const [till, robot, crumb, paper, bell] = await Promise.all([bigTill(), smallRobot(), new Workbench("crumb of a coin").add("gloss", ball(0.045, 0, 0, 0, [1.2, 0.8, 1], 10), "#ffc83d").glue(), bill.glue(), new Workbench("bell of a till").add("gold", put(turned(0.05, 0.1, 0.09, 18, 0.025), 0, 0.04, 0), "#f7cf7a").add("gold", ball(0.03, 0, 0.1, 0), "#f7cf7a").glue()]);
    return new CrumbTill(host, spot, { till, robot, crumb, paper, bell });
  }
  private readonly side: number;
  private constructor(host: SightHost, spot: Spot, { till, robot, crumb, paper, bell }: Record<"till" | "robot" | "crumb" | "paper" | "bell", THREE.Group>) {
    super(host, { ...spot, x: 1.75, turn: 0.3 });
    [this.robot, this.crumb, this.bill, this.bell, this.side] = [robot, crumb, paper, bell, spot.side];
    this.show(till, robot, crumb, paper, bell);
  }
  protected pose(time: number): void {
    const { side } = this;
    const part = time % CRUMBS_EVERY;
    const hop = Math.sin(clamp((part - 0.5) / 0.4, 0, 1) * Math.PI);
    this.robot.position.set(-side * 0.62, hop * 0.13, 0.5);
    this.robot.rotation.set(0, side * 0.75, Math.sin(time * 2.1) * 0.03);
    this.robot.scale.set(1.05 - hop * 0.05, 1.05 + hop * 0.08, 1.05 - hop * 0.05);
    const flies = clamp((part - 0.8) / (PAID - 0.8), 0, 1);
    this.crumb.visible = part > 0.75 && part < PAID;
    this.crumb.position.set(-side * (0.5 - flies * 0.42), 0.5 + flies * 0.35 + Math.sin(flies * Math.PI) * 0.35, 0.66 - flies * 0.5);
    const rings = Math.exp(-Math.max(0, part - PAID) * 3) * (part > PAID ? 1 : 0);
    this.bell.position.set(side * 0.2, 1.12, -0.05);
    this.bell.rotation.z = Math.sin(part * 14) * 0.3 * rings;
    // It comes out for much longer than anybody expects, and is torn off at the end of the round.
    const long = 0.06 + smoothstep(PAID + 0.1, CRUMBS_EVERY - 0.6, part) * 0.94;
    const falls = smoothstep(CRUMBS_EVERY - 0.35, CRUMBS_EVERY, part);
    this.bill.position.set(side * 0.16, 1.0 - falls * 0.75, 0.33 + falls * 0.1);
    this.bill.scale.set(1, long * (1 - falls * 0.85), 1);
  }
  protected override sounds(before: number, time: number): void {
    if (comesRound(before, time, PAID, CRUMBS_EVERY)) this.host.services.audio.plate();
  }
}
/** Round and butter yellow, with fat buttons, on a chest. */
function bigTill(): Promise<THREE.Group> {
  const bench = new Workbench("till for crumbs");
  bench.add("wood", put(board(0.92, 0.46, 0.6, 0.06), 0, 0.23, 0));
  bench.add("gloss", put(board(0.82, 0.24, 0.56, 0.08), 0, 0.58, 0), "#ee8a7a").add("gloss", put(board(0.6, 0.04, 0.03, 0.015), 0, 0.58, 0.28), "#fff0d6");
  bench.add("gloss", put(board(0.76, 0.44, 0.44, 0.13), 0, 0.9, -0.04), "#ffd97a").add("gloss", put(board(0.34, 0.05, 0.06, 0.02), 0.1, 1.01, 0.18), "#fff0d6");
  for (let i = 0; i < 6; i++) bench.add("gloss", put(turned(0.045, 0.05, 0.06, 14, 0.015), -0.22 + (i % 3) * 0.12, 0.92 - Math.floor(i / 3) * 0.11, 0.19, { tilt: Math.PI / 2 }), ["#8fd0bd", "#f79ab5", "#8dbdf5"][i % 3]!);
  return bench.glue();
}

const DAY = 5.2;
/** A shop that is open nearly always. For as long as it takes to drink a cup of tea, it isn't. */
export class NearlyAlwaysOpen extends GrownUps {
  protected readonly still = 2.4;
  private readonly blind: THREE.Group;
  private readonly cup: THREE.Group;
  private readonly steam: THREE.Group;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const blind = new Workbench("blind of a shop");
    for (let i = 0; i < 9; i++) blind.add("cloth", put(board(1.02, 0.1, 0.03, 0.012), 0, -0.045 - i * 0.09, 0), i % 2 ? "#fff3df" : "#ee8a7a");
    blind.add("wood", put(turned(0.03, 0.03, 1.06, 12, 0.01), 0, -0.82, 0, { lean: Math.PI / 2 }));
    const cup = new Workbench("cup of tea").add("gloss", put(turned(0.12, 0.08, 0.14, 20, 0.02), 0, 0.09, 0), "#ffffff").add("gloss", put(turned(0.105, 0.105, 0.02, 18, 0.004), 0, 0.155, 0), "#c9824a").add("gloss", put(turned(0.17, 0.17, 0.025, 22, 0.01), 0, 0.012, 0), "#8dbdf5").add("gloss", put(plain(new THREE.TorusGeometry(0.05, 0.018, 7, 14)), 0.13, 0.09, 0), "#ffffff");
    const steam = new Workbench("steam of a cup of tea").add("matt", ball(0.05, 0, 0, 0, [1, 0.9, 1], 12), "#ffffff").add("matt", ball(0.038, 0.03, 0.09, 0, [1, 0.9, 1], 12), "#ffffff").add("matt", ball(0.028, -0.01, 0.17, 0, [1, 0.9, 1], 12), "#ffffff");
    const [people, stand, ...parts] = await Promise.all([GrownUps.gather(host), shop(), blind.glue(), cup.glue(), steam.glue()]);
    const words = new Label([{ text: "SHUT", size: 170 }, { text: "for tea", size: 130 }], 0.62, 0.4, { background: "#fff6e4", ink: "#4a2a5a", border: "#8a5aa8" }, 0.25);
    words.mesh.position.set(0, -0.42, 0.024);
    parts[0].add(words.mesh);
    return new NearlyAlwaysOpen(host, spot, people, { stand, blind: parts[0], cup: parts[1], steam: parts[2] });
  }
  private constructor(host: SightHost, spot: Spot, people: People, { stand, blind, cup, steam }: Record<"stand" | "blind" | "cup" | "steam", THREE.Group>) {
    super(host, { ...spot, x: 1.8, turn: 0.35 }, people);
    [this.blind, this.cup, this.steam] = [blind, cup, steam];
    this.show(stand, blind, cup, steam);
  }
  protected pose(time: number): void {
    const part = time % DAY;
    const shut = smoothstep(1.1, 1.45, part) * (1 - smoothstep(3.5, 4, part));
    this.blind.position.set(0, 1.55, 0.2);
    this.blind.scale.y = 0.14 + shut * 0.86;
    this.people.begin();
    // He looks at his watch, and then he is gone.
    this.person(1, { x: 0, y: 0.42 - shut * 0.34, z: -0.12, size: 0.98, turn: 0, tilt: 0.05, looks: Math.sin(time * 1.2) * 0.25, nods: smoothstep(0.5, 0.8, part) * (1 - shut) * 0.3 });
    this.people.end();
    this.cup.position.set(0.4, 0.66, 0.36);
    this.steam.position.set(0.4, 0.9 + (time % 1.6) * 0.09, 0.36);
    this.steam.scale.setScalar(0.4 + 0.6 * Math.sin(((time % 1.6) / 1.6) * Math.PI));
  }
  protected override sounds(before: number, time: number): void {
    if (comesRound(before, time, 1.45, DAY)) this.host.services.audio.tock(0, 0.5);
  }
}
function shop(): Promise<THREE.Group> {
  const bench = new Workbench("shop that is nearly always open");
  bench.add("paint", put(board(1.2, 0.54, 0.62, 0.05), 0, 0.3, 0), "#8fb0ee", 0).add("paint", put(board(1.3, 0.08, 0.74, 0.035), 0, 0.61, 0.03), PAINT.cream, 0);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.12, 1.06, 0.12, 0.045), side * 0.56, 1.13, 0.16), PAINT.cream, 0);
  for (let i = 0; i < 6; i++) bench.add("cloth", put(board(0.215, 0.05, 0.62, 0.02), -0.525 + i * 0.21, 1.72, 0.18, { tilt: 0.32 }), i % 2 ? "#fff3df" : TOMATO).add("cloth", put(turned(0.105, 0.105, 0.04, 16, 0.012), -0.525 + i * 0.21, 1.61, 0.49, { tilt: Math.PI / 2 }), i % 2 ? "#fff3df" : TOMATO);
  return bench.glue();
}
