import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { movingMaterial } from "../../engine/raytrace-surface.ts";
import { FONTS } from "../../engine/text.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { Cards } from "../../world/cards.ts";
import { board, PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, People, several } from "./people.ts";

// What both market halls have in them: the string with the prices, the same four people, and a gardener.

/** Metres into the hall. */
export const STRING_AT = 9.6;
export const CROWD_AT = 8.3;
const GARDENER_AT = 8;
/** From the middle of the line. */
const GARDENER_X = -1.78;
const PLANT_X = -1.16;
const STOOL = 0.42;

const PAPER = "#fff6e3";
const INK = "#3a2f28";
export const RED_PAINT = new THREE.Color("#e0423a");
export const GREEN_PAINT = new THREE.Color("#4cc868");
const RED_SIGN = "#b3211f";
const GREEN_SIGN = "#1f7038";

type Way = "level" | "down" | "up";
/** `way`: an arrow and nothing else. There is no number on any of them. */
export type Paper = { way: Way } | { words: readonly string[]; paper: string; ink: string };
const TICKETS: Record<Way, Paper> = { level: { way: "level" }, down: { way: "down" }, up: { way: "up" } };
export const A_BIT_RED: Paper = { words: ["A BIT", "RED"], paper: PAPER, ink: RED_SIGN };
export const ALL_GENIUSES: Paper = { words: ["ALL", "GENIUSES"], paper: PAPER, ink: GREEN_SIGN };
export const FIRST: Paper = { words: ["1"], paper: PAPER, ink: GREEN_SIGN };

const CARD = { pixels: [384, 320], size: [0.58, 0.483], columns: 3, rows: 2 } as const;
function drawPaper(context: CanvasRenderingContext2D, paper: Paper, width: number, height: number): void {
  const isArrow = "way" in paper;
  const [ground, ink] = isArrow ? { level: [PAPER, INK], down: [RED_SIGN, PAPER], up: [GREEN_SIGN, PAPER] }[paper.way] : [paper.paper, paper.ink];
  context.fillStyle = ground!;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = context.fillStyle = ink!;
  context.lineWidth = 12;
  context.strokeRect(12, 12, width - 24, height - 24);
  if (!isArrow) {
    context.textAlign = "center";
    context.textBaseline = "middle";
    const size = Math.min(250, (height - 60) / paper.words.length);
    for (const [i, word] of paper.words.entries()) {
      context.font = `400 ${size * 1.05}px ${FONTS.hand}`;
      context.fillText(word, width / 2, height / 2 + (i - (paper.words.length - 1) / 2) * size + size * 0.06, width - 56);
    }
    return;
  }
  // As fat as it goes, with round corners.
  context.translate(width / 2, height / 2);
  context.rotate({ level: -Math.PI / 2, down: 0, up: Math.PI }[paper.way]);
  context.lineJoin = "round";
  context.lineWidth = 34;
  context.beginPath();
  for (const [x, y] of [[-34, -84], [34, -84], [34, 0], [92, 0], [0, 88], [-92, 0], [-34, 0]] as const) context.lineTo(x, y);
  context.closePath();
  context.fill();
  context.stroke();
}

const TICKET_COUNT = 7;
const HALF = 2.2;
/** How high the string hangs, from 0 at its left end to 1 at its right. It goes over the wagon and comes down beside it, or the other way round. */
function crash(t: number): number {
  const plunge = Math.max(0, t - 0.66) / 0.34;
  return 3.02 - t * 0.55 - plunge ** 1.25 * 1.62 + Math.sin(t * 19) * 0.055;
}
const HANGS: Record<Way, (t: number) => number> = { level: (t) => 2.78 - Math.sin(t * Math.PI) * 0.1, down: crash, up: (t) => crash(1 - t) };
/** Seconds after the beginning at which a ticket turns, and how long it takes. */
const TURNS = { first: 0.5, each: 0.28, takes: 0.4 };
/** The string has got to where it goes. */
const SETTLED = TURNS.first + TICKET_COUNT * TURNS.each + 0.4;

const CROWD_COLORS = colors(["#e79aa2", "#4a82bd", "#efb52f", "#5fb0a0"]);
const HEADS = colors(["#ffe2bd", "#f2c08c", "#fff6e6", "#c98d5c"]);
export const somebody = (i: number) => ({ color: CROWD_COLORS[i]!, wood: HEADS[i]! });
const GARDENER = { color: new THREE.Color("#4a82bd"), wood: new THREE.Color("#ffe2bd") };
const STRAW = new THREE.Color("#f0c860");
const WHITE = new THREE.Color("#fff");
const WATER = new THREE.Color("#8fd0ee");
/** Seconds from one time he tips the can to the next. */
const WATERS_EVERY = 2.6;

/** The string, and the gardener below it. Neither knows what the other does. */
export class Market {
  readonly group = new THREE.Group();
  readonly people: People;
  readonly papers: Cards<Paper>;
  private readonly gardener: People;
  private readonly garden: Record<"can" | "plant" | "leaf" | "drop", Crowd>;
  private readonly cord: THREE.InstancedMesh;
  private readonly at = new THREE.Matrix4();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly shown: readonly Paper[];
  private time = 0;

  static async load(isPlain: boolean, shown: readonly Paper[]): Promise<Market> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const own = { inTheirOwnColors: true };
    const [people, gardener, can, plant, leaf, drop] = await Promise.all([People.load(["cap"], { isPlain }), People.load(["cap"], { isPlain, ...own }), several(wateringCan(), 1, own), several(pottedPlant(), 1, own), several(newLeaf(), 1, own), several(waterDrop(), 4, own)]);
    return new Market(shown, people, gardener, { can, plant, leaf, drop });
  }
  private constructor(shown: readonly Paper[], people: People, gardener: People, garden: Market["garden"]) {
    this.shown = [...Object.values(TICKETS), ...shown];
    this.people = people;
    this.gardener = gardener;
    this.garden = garden;
    this.papers = new Cards(CARD, drawPaper);
    this.cord = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 7).rotateX(Math.PI / 2), movingMaterial(new THREE.MeshStandardMaterial({ color: INK, roughness: 0.9 })), TICKET_COUNT + 1);
    this.cord.frustumCulled = false;
    this.group.add(people.group, gardener.group, this.papers.crowd.group, this.cord, ...Object.values(garden).map(({ group }) => group));
  }
  begin(dt: number): void {
    this.time += dt;
    this.people.begin();
    this.papers.begin(this.shown);
  }
  end(): void {
    this.people.end();
    this.papers.end();
  }
  /** Its middle, and its size next to that of a ticket. */
  sign(paper: Paper, x: number, y: number, z: number, wide: number, high: number, { turn = 0, lean = 0 } = {}): void {
    this.papers.add(paper, posed(this.at, x, y, z, { turn, lean, size: [wide / CARD.size[0], high / CARD.size[1], 1] }));
  }

  /** `since` it began to go that way, in seconds. Returns how many tickets have turned. */
  string(z: number, way: Way, since: number): number {
    const share = smoothstep(TURNS.first, SETTLED, since);
    const [level, goal] = [HANGS.level, HANGS[way]];
    // It swings after it has got there, less every time.
    const swings = since > 0 ? Math.sin(since * 2.6) * 0.05 * Math.exp(-Math.max(0, since - SETTLED) * 0.7) * share : 0;
    const height = (t: number) => level(t) + (goal(t) - level(t)) * share + swings * Math.sin(t * Math.PI);
    let turnedOver = 0;
    for (let i = 0; i <= TICKET_COUNT; i++) {
      const [t, next] = [i / (TICKET_COUNT + 1), (i + 1) / (TICKET_COUNT + 1)];
      this.from.set((t * 2 - 1) * (HALF + 0.35), height(t), z);
      this.to.set((next * 2 - 1) * (HALF + 0.35), height(next), z);
      this.cord.setMatrixAt(i, between(this.at, this.from, this.to));
      if (i === 0) continue;
      const flip = clamp((since - TURNS.first - (i - 1) * TURNS.each) / TURNS.takes, 0, 1);
      if (flip > 0) turnedOver++;
      const angle = smoothstep(0, 1, flip) * Math.PI;
      // From behind it would be the wrong way round, so what is behind is drawn on the front of it.
      this.papers.add(TICKETS[flip > 0.5 ? way : "level"], posed(this.at, this.from.x, this.from.y - 0.27, z + 0.03, { turn: flip > 0.5 ? angle - Math.PI : angle, lean: Math.sin(i * 2.3) * 0.05 + swings }));
    }
    this.cord.instanceMatrix.needsUpdate = true;
    return turnedOver;
  }

  /** He has a plant to look after, whatever the day is like. `leaf` is how much of the new one there is. Returns whether a drop has just fallen. */
  water(startZ: number, leaf: number, isStill: boolean): boolean {
    const { gardener, garden } = this;
    const z = startZ - GARDENER_AT;
    const moment = isStill ? 0.9 : this.time % WATERS_EVERY;
    const tips = smoothstep(0.2, 0.6, moment) * (1 - smoothstep(1.7, 2.1, moment));
    gardener.begin();
    for (const crowd of Object.values(garden)) crowd.begin();
    // He faces the plant, and nothing else.
    const hat = gardener.draw({ x: GARDENER_X, z, size: 1.3, turn: Math.PI / 2 - 0.55, tilt: tips * 0.06, looks: 0.25, nods: 0.12 + tips * 0.1, ...GARDENER });
    gardener.wear("cap", hat, STRAW);
    garden.can.add(posed(this.at, GARDENER_X + 0.34, 0.92, z + 0.24, { turn: -0.2, lean: -0.15 - tips * 0.5, size: 1.15 }), WHITE);
    garden.plant.add(posed(this.at, PLANT_X, 0, z + 0.3), WHITE);
    if (leaf > 0) garden.leaf.add(posed(this.at, PLANT_X, STOOL + 0.66, z + 0.3, { size: Math.max(0.01, leaf) }), WHITE);
    for (let i = 0; i < 4; i++) {
      const falls = (moment - 0.6 - i * 0.3) / 0.34;
      if (falls > 0 && falls < 1) garden.drop.add(posed(this.at, PLANT_X - 0.1 + falls * 0.06, 0.96 - falls * falls * 0.28, z + 0.27), WATER);
    }
    gardener.end();
    for (const crowd of Object.values(garden)) crowd.end();
    const hasDripped = moment > 0.94 && this.dripped < 0.94;
    this.dripped = moment;
    return hasDripped && !isStill;
  }
  private dripped = 0;
  dispose(): void {
    this.people.dispose();
    this.gardener.dispose();
    this.papers.dispose();
    this.cord.dispose();
    this.cord.geometry.dispose();
    (this.cord.material as THREE.Material).dispose();
    for (const crowd of Object.values(this.garden)) crowd.dispose();
  }
}

const ALONG = new THREE.Vector3(0, 0, 1);
const way = new THREE.Vector3();
const middle = new THREE.Vector3();
const turn = new THREE.Quaternion();
const size = new THREE.Vector3(1, 1, 1);
function between(into: THREE.Matrix4, from: THREE.Vector3, to: THREE.Vector3): THREE.Matrix4 {
  way.subVectors(to, from);
  size.z = way.length();
  return into.compose(middle.addVectors(from, to).multiplyScalar(0.5), turn.setFromUnitVectors(ALONG, way.normalize()), size);
}

/** Its spout points along +x. */
function wateringCan(): Workbench {
  const bench = new Workbench("watering can");
  bench.add("paint", turned(0.12, 0.14, 0.22, 18, 0.03), PAINT.yellow, 0.4);
  bench.add("paint", put(turned(0.022, 0.032, 0.26, 10), 0.2, 0.05, 0, { lean: -0.95 }), PAINT.yellow, 0.3);
  bench.add("paint", put(turned(0.055, 0.03, 0.05, 12, 0.01), 0.32, 0.135, 0, { lean: -0.95 }), PAINT.red, 0.2);
  return bench.add("paint", plain(new THREE.TorusGeometry(0.1, 0.02, 7, 16, Math.PI).translate(0, 0.1, 0)), PAINT.red, 0.2);
}
const LEAF = new THREE.SphereGeometry(0.1, 10, 7).scale(1, 0.22, 0.6).translate(0.09, 0, 0);
/** On a stool, so that he needn't bend. */
function pottedPlant(): Workbench {
  const bench = new Workbench("potted plant");
  bench.add("paint", put(turned(0.2, 0.17, STOOL, 18, 0.03), 0, STOOL / 2, 0), PAINT.cream, 0.5);
  bench.add("paint", put(turned(0.15, 0.105, 0.2, 18, 0.02), 0, STOOL + 0.1, 0), PAINT.orange, 0.4);
  bench.add("paint", put(turned(0.165, 0.165, 0.05, 18, 0.015), 0, STOOL + 0.2, 0), PAINT.orange, 0.4);
  bench.add("paint", put(turned(0.018, 0.024, 0.45, 8), 0, STOOL + 0.43, 0), PAINT.green, 0);
  for (const [y, turn] of [[0.36, 0.3], [0.45, 3.3]] as const) bench.add("paint", plain(LEAF.clone().rotateZ(0.45).rotateY(turn).translate(0, STOOL + y, 0)), "#7cc06a", 0);
  return bench;
}
/** Straight up. It is the only thing here that goes that way. */
function newLeaf(): Workbench {
  const bench = new Workbench("new leaf");
  for (const side of [-1, 1]) bench.add("paint", plain(LEAF.clone().scale(1.9, 1.9, 1.9).rotateZ(1.05).scale(side, 1, 1)), "#8fdb74", 0);
  return bench;
}
const waterDrop = (): Workbench => new Workbench("water").add("gloss", plain(new THREE.SphereGeometry(0.024, 8, 6).scale(1, 1.4, 1)));
/** For hiding behind. It is for lemons, and there is room behind it for one. */
export function crate(): Workbench {
  const bench = new Workbench("crate");
  for (let i = 0; i < 3; i++) bench.add("paint", put(board(0.8, 0.15, 0.05, 0.02), 0, 0.1 + i * 0.17, 0.2), PAINT.yellow, 0.6);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.06, 0.52, 0.42, 0.02), side * 0.38, 0.27, 0), PAINT.orange, 0.5);
  return bench;
}
/** Folded out of paper, five points round. */
export function paperCrown(): Workbench {
  const bench = new Workbench("paper crown");
  bench.add("paint", put(turned(0.2, 0.19, 0.1, 20, 0.012), 0, 0.31, -0.01), PAINT.yellow, 0.2);
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    bench.add("paint", put(turned(0.002, 0.075, 0.15, 8, 0.001), Math.sin(angle) * 0.15, 0.42, Math.cos(angle) * 0.15 - 0.01), PAINT.yellow, 0.2);
    bench.add("paint", plain(new THREE.SphereGeometry(0.03, 8, 6).translate(Math.sin(angle) * 0.15, 0.5, Math.cos(angle) * 0.15 - 0.01)), PAINT.red, 0);
  }
  return bench;
}
/** A step of the podium, a metre high. */
export const step = (): Workbench => new Workbench("podium").add("paint", put(board(0.36, 1, 0.42, 0.03), 0, 0.5, 0), PAINT.cream, 0.5);

