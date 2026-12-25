import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { posed } from "../../life/bodies.ts";
import { crowdOf } from "../../play/machines/sum-checkers.ts";
import type { Crowd } from "../../world/assets.ts";
import { Cards } from "../../world/cards.ts";
import { PAINT, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { colors, keepColors, People, type Person } from "./people.ts";
import type { RoomHost } from "./room.ts";

// What both market halls have in them: the string with the prices, somebody who takes them to heart, and a gardener.
// One of each is loaded for both halls, or everything here would be drawn twice as often.

/** Metres into the hall. */
const STRING_AT = 10.9;
export const PEOPLE_AT = 9.6;
/** From the middle of the line. */
export const TOY_X = 1.85;
/** A metre of him, on his feet. The bucket is as large for his head as it is under his feet. */
export const TOY_SIZE = 1.45;
export const BUCKET = { tall: 0.48, besideX: 0.85 };
const GARDENER = { x: -1.82, size: 1.55 };
const PLANT = { x: -1.2, nearer: 0.55 };
const STOOL = 0.42;

const PAPER = "#fff6e3";
const INK = "#3a2f28";
const RED_SIGN = "#b3211f";
const GREEN_SIGN = "#1f7038";

type Way = "level" | "down" | "up";
/** `way`: an arrow and nothing else. There is no number on any of them. */
type Paper = { way: Way } | { words: readonly string[]; paper: string; ink: string };
const TICKETS: Record<Way, Paper> = { level: { way: "level" }, down: { way: "down" }, up: { way: "up" } };
export const A_BIT_RED: Paper = { words: ["A BIT", "RED"], paper: PAPER, ink: RED_SIGN };
export const GENIUS: Paper = { words: ["GENIUS"], paper: PAPER, ink: GREEN_SIGN };
const PAPERS: readonly Paper[] = [...Object.values(TICKETS), A_BIT_RED, GENIUS];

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
const TURNS = { first: 0.4, each: 0.24, takes: 0.4 };
/** The string has got to where it goes. */
const SETTLED = TURNS.first + TICKET_COUNT * TURNS.each + 0.4;
const turnOf = (ticket: number, since: number): number => clamp((since - TURNS.first - ticket * TURNS.each) / TURNS.takes, 0, 1);
/** How many tickets have begun to turn. */
export const turnedBy = (since: number): number => Array.from({ length: TICKET_COUNT }, (_, i) => turnOf(i, since)).filter((share) => share > 0).length;

const [TOY_COAT, TOY_HEAD, GARDENER_COAT, GARDENER_HEAD, WATER] = colors(["#ffc62e", "#fff1da", "#4a82bd", "#ffe2bd", "#8fd0ee"]) as [THREE.Color, THREE.Color, THREE.Color, THREE.Color, THREE.Color];
/** Seconds from one time he tips the can to the next, and until the first drop is on the leaves. */
const WATERS = { every: 2.6, drips: 0.94 };
export const hasDripped = (before: number, time: number): boolean => Math.floor((before - WATERS.drips) / WATERS.every) < Math.floor((time - WATERS.drips) / WATERS.every);
/** The can in the middle of its tipping. */
export const WATERING = 0.9;

type Thing = "string" | "can" | "plant" | "flower" | "drop" | "bucket" | "crown" | "strawHat";
/** Too small, or too high up, for anybody to miss their shadow. */
const SHADOWLESS: ReadonlySet<Thing> = new Set(["string", "can", "flower", "drop", "crown", "strawHat"]);

/** Everybody and everything of both days. Whatever a hall has shown last stays, until it shows something else. */
export class Market {
  private readonly group = new THREE.Group();
  private readonly people: People;
  private readonly things: Record<Thing, Crowd>;
  private readonly papers = new Cards(CARD, drawPaper);
  private readonly halls = new Map<number, () => void>();
  private readonly at = new THREE.Matrix4();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();

  static async load(ride: RoomHost): Promise<Market> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const [people, ...crowds] = await Promise.all([
      People.load([], { isPlain: ride.services.gfx.quality === "low", inTheirOwnColors: true, moveTheirArms: true }),
      ...Object.entries(SHAPES).map(async ([thing, make]) => {
        const crowd = crowdOf(await make().glue(), 4);
        keepColors(crowd.group);
        for (const mesh of crowd.meshes) mesh.castShadow = !SHADOWLESS.has(thing as Thing);
        return [thing, crowd] as const;
      }),
    ]);
    const market = new Market(people, Object.fromEntries(crowds) as Record<Thing, Crowd>);
    ride.scene.add(market.group);
    return market;
  }
  private constructor(people: People, things: Record<Thing, Crowd>) {
    [this.people, this.things] = [people, things];
    this.group.add(people.group, this.papers.crowd.group, ...Object.values(things).map(({ group }) => group));
  }
  /** `lay` puts down what is in this hall. Null: nothing is. */
  show(hall: number, lay: (() => void) | null): void {
    if (lay) this.halls.set(hall, lay);
    else if (!this.halls.delete(hall)) return;
    this.group.visible = this.halls.size > 0;
    this.people.begin();
    this.papers.begin(PAPERS);
    for (const crowd of Object.values(this.things)) crowd.begin();
    for (const layHall of this.halls.values()) layHall();
    for (const crowd of Object.values(this.things)) crowd.end();
    this.papers.end();
    this.people.end();
  }

  /** Its middle, and its size next to that of a ticket. */
  sign(paper: Paper, x: number, y: number, z: number, wide: number, high: number, lean = 0): void {
    this.papers.add(paper, posed(this.at, x, y, z, { lean, size: [wide / CARD.size[0], high / CARD.size[1], 1] }));
  }
  /** `since` it began to go that way, in seconds. */
  string(startZ: number, way: Way, since: number): void {
    const z = startZ - STRING_AT;
    const share = smoothstep(TURNS.first, SETTLED, since);
    const [level, goal] = [HANGS.level, HANGS[way]];
    // It swings after it has got there, less every time.
    const swings = since > 0 ? Math.sin(since * 2.6) * 0.05 * Math.exp(-Math.max(0, since - SETTLED) * 0.7) * share : 0;
    const height = (t: number) => level(t) + (goal(t) - level(t)) * share + swings * Math.sin(t * Math.PI);
    for (let i = 0; i <= TICKET_COUNT; i++) {
      const [t, next] = [i / (TICKET_COUNT + 1), (i + 1) / (TICKET_COUNT + 1)];
      this.from.set((t * 2 - 1) * (HALF + 0.35), height(t), z);
      this.to.set((next * 2 - 1) * (HALF + 0.35), height(next), z);
      this.things.string.add(between(this.at, this.from, this.to));
      if (i === 0) continue;
      const flip = turnOf(i - 1, since);
      const angle = smoothstep(0, 1, flip) * Math.PI;
      // From behind it would be the wrong way round, so what is behind is drawn on the front of it.
      this.papers.add(TICKETS[flip > 0.5 ? way : "level"], posed(this.at, this.from.x, this.from.y - 0.27, z + 0.03, { turn: flip > 0.5 ? angle - Math.PI : angle, lean: Math.sin(i * 2.3) * 0.05 + swings }));
    }
  }

  /** The one who takes it to heart. Returns where his head is, for what goes on it. */
  toy(how: Omit<Person, "size" | "color" | "wood">): THREE.Matrix4 {
    return this.people.draw({ ...how, size: TOY_SIZE, color: TOY_COAT, wood: TOY_HEAD });
  }
  /** It is always upside down: its rim is at the origin, and he fits under it. */
  bucket(matrix: THREE.Matrix4): void {
    this.things.bucket.add(matrix);
  }
  crown(head: THREE.Matrix4, above: number, size: number): void {
    this.things.crown.add(posed(this.at, 0, above, 0, { size }).premultiply(head));
  }
  /** He has a plant to look after, whatever the day is like. `flowers` is how much of each there is, and `size` how much of all of it. */
  gardener(startZ: number, moment: number, flowers: readonly number[], size = 1): void {
    const { things } = this;
    const z = startZ - PEOPLE_AT;
    const into = moment % WATERS.every;
    const tips = smoothstep(0.2, 0.6, into) * (1 - smoothstep(1.7, 2.1, into));
    const k = (GARDENER.size / 1.3) * size;
    // He faces the plant, and nothing else.
    const holds = { fore: 1.05 + tips * 0.15, out: -0.2 };
    const head = this.people.draw({ x: GARDENER.x, z, size: GARDENER.size * size, turn: 0.7, tilt: tips * 0.06, nods: 0.1 + tips * 0.08, arms: [holds, holds], color: GARDENER_COAT, wood: GARDENER_HEAD });
    things.strawHat.add(head);
    things.can.add(posed(this.at, GARDENER.x + 0.3 * k, 0.6 * k + tips * 0.1, z + 0.28 * k, { turn: -0.74, lean: -0.1 - tips * 0.5, size: 1.15 * k }));
    things.plant.add(posed(this.at, PLANT.x, 0, z + PLANT.nearer, { size }));
    for (const [i, grown] of flowers.entries()) if (grown > 0) things.flower.add(posed(this.at, PLANT.x, (STOOL + (i ? 0.36 : 0.52)) * size, z + PLANT.nearer + 0.01, { lean: i ? -0.85 : 0.12, size: grown * size }));
    for (let i = 0; i < 4; i++) {
      const falls = (into - 0.6 - i * 0.3) / 0.34;
      if (falls > 0 && falls < 1 && size === 1) things.drop.add(posed(this.at, PLANT.x - 0.08 + falls * 0.05, 0.92 - falls * falls * 0.28, z + PLANT.nearer - 0.05), WATER);
    }
  }
  dispose(): void {
    this.group.removeFromParent();
    this.people.dispose();
    this.papers.dispose();
    for (const crowd of Object.values(this.things)) crowd.dispose();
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

const LEAF = new THREE.SphereGeometry(0.1, 10, 7).scale(1.3, 0.25, 0.75).translate(0.12, 0, 0);
/** Every one is of paint alone, so that each is drawn in one go. */
const SHAPES: Record<Thing, () => Workbench> = {
  /** A metre long. */
  string: () => new Workbench("price string").add("paint", plain(new THREE.CylinderGeometry(0.018, 0.018, 1, 7).rotateX(Math.PI / 2)), INK, 0),
  /** Its spout points along +x. */
  can: () => {
    const bench = new Workbench("watering can");
    bench.add("paint", turned(0.12, 0.14, 0.22, 18, 0.03), "#fffaf0", 0.2);
    bench.add("paint", put(turned(0.022, 0.032, 0.26, 10), 0.2, 0.05, 0, { lean: -0.95 }), "#4fa3e3", 0.2);
    bench.add("paint", put(turned(0.055, 0.03, 0.05, 12, 0.01), 0.32, 0.135, 0, { lean: -0.95 }), "#4fa3e3", 0.2);
    return bench.add("paint", plain(new THREE.TorusGeometry(0.1, 0.02, 7, 16, Math.PI).translate(0, 0.1, 0)), "#4fa3e3", 0.2);
  },
  /** On a stool, so that he needn't bend. */
  plant: () => {
    const bench = new Workbench("potted plant");
    bench.add("paint", put(turned(0.2, 0.17, STOOL, 18, 0.03), 0, STOOL / 2, 0), PAINT.cream, 0.5);
    bench.add("paint", put(turned(0.15, 0.105, 0.2, 18, 0.02), 0, STOOL + 0.1, 0), "#7a5aa8", 0.2);
    bench.add("paint", put(turned(0.165, 0.165, 0.05, 18, 0.015), 0, STOOL + 0.2, 0), "#7a5aa8", 0.2);
    bench.add("paint", put(turned(0.018, 0.024, 0.36, 8), 0, STOOL + 0.36, 0), PAINT.green, 0);
    for (const [y, yaw] of [[0.3, 0.5], [0.36, 2.7], [0.42, 4.6]] as const) bench.add("paint", plain(LEAF.clone().rotateZ(0.45).rotateY(yaw).translate(0, STOOL + y, 0)), "#5fae4e", 0);
    return bench;
  },
  /** With its stalk, which begins at the origin. It looks at whoever comes. */
  flower: () => {
    const bench = new Workbench("flower");
    bench.add("paint", put(turned(0.014, 0.018, 0.22, 8), 0, 0.11, 0), PAINT.green, 0);
    for (let i = 0; i < 6; i++) bench.add("paint", plain(new THREE.SphereGeometry(0.075, 10, 7).scale(1, 0.72, 0.4).translate(0.095, 0, 0).rotateZ((i / 6) * Math.PI * 2).rotateX(-0.25).translate(0, 0.27, 0.01)), "#fffaf0", 0);
    return bench.add("paint", plain(new THREE.SphereGeometry(0.058, 12, 8).scale(1, 1, 0.7).translate(0, 0.27, 0.035)), PAINT.yellow, 0);
  },
  drop: () => new Workbench("water").add("paint", plain(new THREE.SphereGeometry(0.03, 8, 6).scale(1, 1.4, 1)), "#fff", 0),
  /** Upside down, with its handle lying round the front of it. */
  bucket: () => {
    const bench = new Workbench("bucket");
    const outline = [[0.375, 0.02], [0.32, 0.45], [0, 0.455], [0, 0.48], [0.32, 0.48], [0.342, 0.46], [0.4, 0]] as const;
    bench.add("paint", plain(new THREE.LatheGeometry(outline.map(([x, y]) => new THREE.Vector2(x, y)).reverse(), 26)), "#4fa3e3", 0);
    bench.add("paint", plain(new THREE.TorusGeometry(0.395, 0.03, 8, 28).rotateX(Math.PI / 2).translate(0, 0.02, 0)), "#fffaf0", 0);
    bench.add("paint", put(turned(0.367, 0.379, 0.08, 26, 0.004), 0, 0.24, 0), "#fffaf0", 0);
    bench.add("paint", plain(new THREE.TorusGeometry(0.42, 0.016, 7, 22, Math.PI).rotateX(Math.PI / 2).scale(1, 1, 1.2).translate(0, 0.03, 0)), "#8a94a8", 0);
    return bench;
  },
  /** Folded out of paper, six points round. */
  crown: () => {
    const bench = new Workbench("paper crown");
    bench.add("paint", put(turned(0.2, 0.19, 0.1, 20, 0.012), 0, 0.31, -0.01), PAINT.yellow, 0);
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      bench.add("paint", put(turned(0.002, 0.075, 0.15, 8, 0.001), Math.sin(angle) * 0.15, 0.42, Math.cos(angle) * 0.15 - 0.01), PAINT.yellow, 0);
      bench.add("paint", plain(new THREE.SphereGeometry(0.03, 8, 6).translate(Math.sin(angle) * 0.15, 0.5, Math.cos(angle) * 0.15 - 0.01)), PAINT.red, 0);
    }
    return bench;
  },
  /** As wide as a gardener's has to be. */
  strawHat: () => {
    const bench = new Workbench("straw hat");
    bench.add("paint", put(turned(0.36, 0.385, 0.03, 26, 0.01), 0, 0.35, -0.03, { tilt: -0.12 }), "#f0c860", 0);
    bench.add("paint", put(turned(0.19, 0.235, 0.2, 22, 0.05), 0, 0.42, -0.04, { tilt: -0.12 }), "#f0c860", 0);
    return bench.add("paint", put(turned(0.232, 0.24, 0.055, 22, 0.01), 0, 0.375, -0.035, { tilt: -0.12 }), PAINT.red, 0);
  },
};
