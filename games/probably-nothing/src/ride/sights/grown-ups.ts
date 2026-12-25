import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People } from "../rooms/people.ts";
import { coin } from "./coins.ts";
import { ball, smallRobot } from "./shapes.ts";
import { comesRound, Sight, type SightHost, type Spot, sway } from "./sight.ts";

// The second half of the ride of today: whoever wears a bowler has come to stay, and is serious about it.

const SUITS = colors(["#9db4ff", "#c9a6f5", "#8fd6dc", "#f7a8c4"]);
const FACES = colors(["#ffe2bd", "#ffd0a0", "#fff6e6", "#fbd3a8"]);
const BOWLER = new THREE.Color("#a67fc8");

/** The people of a sight, who all wear the same hat. */
abstract class GrownUps extends Sight {
  protected readonly people: People;
  protected constructor(host: SightHost, spot: Spot, people: People) {
    super(host, spot);
    this.people = people;
    this.group.add(people.group);
  }
  protected static gather(host: SightHost): Promise<People> {
    return People.load(["bowler"], { isPlain: host.services.gfx.quality === "low" });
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

/** The coin that had a nightcap has a bowler now, and a box with a cushion. One gentleman bows to it, again and again. */
export class NicerBox extends GrownUps {
  protected readonly still = 2.2;
  private readonly lid: THREE.Group;
  private readonly coin: THREE.Group;
  private readonly side: number;
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const [people, box, lid, prized, hat] = await Promise.all([GrownUps.gather(host), jewelBox(), jewelLid(), coin("bitcoin", 0.3), bowlerForACoin()]);
    return new NicerBox(host, spot, people, { box, lid, prized, hat });
  }
  private constructor(host: SightHost, spot: Spot, people: People, { box, lid, prized, hat }: Record<"box" | "lid" | "prized" | "hat", THREE.Group>) {
    super(host, { ...spot, x: 1.75, turn: 0.3 }, people);
    hat.position.y = 0.255;
    prized.add(hat);
    lid.position.set(0, 0.98, -0.3);
    [this.lid, this.coin, this.side] = [lid, prized, spot.side];
    this.show(box, lid, prized);
  }
  protected pose(time: number): void {
    this.lid.rotation.x = -1.15 - sway(time, 5) * 0.08;
    this.coin.position.set(0, 1.27, 0.02);
    // It lets itself be looked at from both sides.
    this.coin.rotation.set(-0.1, Math.sin(time * 1.1) * 0.45, 0);
    this.people.begin();
    const bows = sway(time, 3.4) ** 2;
    this.person(0, { x: -this.side * 0.72, z: 0.42, size: 1.1, turn: this.side * 1.6, tilt: bows * 0.5, looks: -this.side * 0.5 * (1 - bows), nods: bows * 0.25 });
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
