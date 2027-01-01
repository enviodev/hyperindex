import * as THREE from "three";
import { KEEPSAKES } from "../../cabin/furniture.ts";
import { brokenLines } from "../../engine/line-breaks.ts";
import { approach, clamp } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import type { SaveData } from "../../save.ts";
import { PAGES } from "../../story/pages.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, scrap, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { KEEPSAKE_OF } from "../made-of.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

type Carry = Extract<Grip, { verb: "carry" }>;

const BOX = { width: 0.66, height: 0.58, depth: 0.5, wall: 0.04 };
/** How high the shelf is that they stand on. */
const TOP = 0.92;
/** From the middle of one to the middle of the next. Leant over by as much as 26 degrees, they lie against each other and don't go through. */
const APART = 0.74;
/** Which box is the player's, and how many there are before anybody else brings one. */
export const PLAYERS_BOX = 8;
export const BOXES = PLAYERS_BOX + 1;
/** A ride of the story, from which a thing goes home. */
export type StoryRide = NonNullable<SaveData["put"]>;
/** The story in three parts, and what there is of each for somebody who has nothing of it. */
const PARTS = [
  { rides: ["genesis", "dao", "kitties", "defi"], without: "dao" },
  { rides: ["jpegs", "peg", "merge", "halt"], without: "halt" },
  { rides: ["weekend", "letters", "head", "locks"], without: "letters" },
] as const satisfies readonly { rides: readonly StoryRide[]; without: StoryRide }[];
export const STORY_RIDES: readonly StoryRide[] = PARTS.flatMap(({ rides }) => rides);
/** What somebody can put into their box, one thing from each part of the story and their own wherever they have any, and what stands in the boxes before it. `seed` is a number of theirs, so that two friends seldom have the same three. */
export function thingsFor(keepsakes: readonly string[], seed: number, put: StoryRide | null): { offered: readonly StoryRide[]; before: readonly StoryRide[] } {
  const offered = PARTS.map(({ rides, without }): StoryRide => {
    if (put && rides.some((ride) => ride === put)) return put;
    const own = rides.filter((ride) => keepsakes.includes(ride));
    return own[seed % own.length] ?? without;
  });
  const others = STORY_RIDES.filter((ride) => !offered.includes(ride));
  // One more than there are boxes. The clock has small writing on it, which nobody can read from the wagon.
  const leftOut = others.includes("head") ? "head" : others.at(-1);
  return { offered, before: others.filter((ride) => ride !== leftOut) };
}
export type Verdict = NonNullable<SaveData["verdict"]>;
/** What the row needs to know of a player. */
export type Player = Pick<SaveData, "read" | "put" | "verdict"> & { keepsakes: readonly string[] };
const NOBODY: Player = { keepsakes: [], read: 0, put: null, verdict: null };
const PAINTS = [PAINT.teal, PAINT.red, PAINT.blue, PAINT.orange, PAINT.green] as const;
/** The only one that somebody else has painted. */
const TENTH = PAINT.yellow;
const THING_SCALE = 2.5;
const STOOL = { x: -1.05, z: 1.25, high: 0.7, radius: 0.46, apart: 0.32 };
/** On a stick behind each thing on the stool, and over it: what it showed. It stands on the box of the player later, further away, and is as many times as large there. */
export const TAG = { width: 0.31, height: 0.21, over: 0.31, behind: 0.1, turn: 0.2, lines: 3, letters: 56, stick: 0.36, onBox: 1.45 } as const;
/** Somebody with a pair of scissors has cut a square into the front. */
const HOLE = { y: 0.32, half: 0.15 };
/** Metres of the largest thing that still goes through it. */
const GOES_IN = 0.286;
/** Two labels on nails in the edge of the shelf, as far from the player's box on one side as on the other, and the nail in its front that one of them is for. */
const LABEL = { width: 0.5, height: 0.228, aside: 0.44, y: 0.74, z: 0.345, hung: 0.89, nail: 0.17, comes: 0.5, from: 0.35, apart: 0.25, letters: 100 } as const;
export const VERDICTS = { nothing: ["IT WAS", "NOTHING"], something: ["IT WAS", "SOMETHING"] } as const satisfies Record<Verdict, readonly string[]>;
/** How bright a bulb is: as a rule, when a lamp is on its box, and when somebody has touched that. For the player's own once it says what it was. */
const BULBS = { usual: 1.6, lit: 2.6, touched: 4, said: 2.4 } as const;
/** Seconds and metres that a thing hops for whoever touches its box, and how much of that a step nearby makes it. */
const HOPS = { seconds: 0.45, high: 0.13, turns: 0.5, step: 0.45 } as const;
const CARD = { height: 0.5, thick: 0.022 };
/** Metres from which anybody sees what is in a box. */
const SEEN_INSIDE = 20;
/** Seconds from in front of the hole to behind it. */
const GOES_THROUGH = 0.32;
/** Metres from the floor of the tenth box up to where its strings are held together. */
export const HANGS_BY = 1.75;

export interface NextBoxParts {
  shelf: THREE.Group;
  boxes: THREE.Group[];
  front: THREE.Group;
  /** One from each ride. */
  things: Map<StoryRide, THREE.Object3D>;
  /** Of the three cards on the stool. */
  sticks: THREE.Object3D[];
  labels: Record<Verdict, THREE.Group>;
  tenth: THREE.Group;
  strings: THREE.Group;
}
/** Where the middle of a box is, from the middle of the player's. */
export const boxAt = (i: number): THREE.Vector3 => new THREE.Vector3((i - PLAYERS_BOX) * APART, TOP, 0);
/** Where whatever pushes at the player's box touches it when it leans over by so many degrees: on its right side, from the middle of that box when it stands. */
export function pushedAt(degrees: number): THREE.Vector3 {
  const [c, s, up] = [Math.cos(THREE.MathUtils.degToRad(degrees)), Math.sin(THREE.MathUtils.degToRad(degrees)), 0.36];
  return new THREE.Vector3(-BOX.width / 2 + BOX.width * c - up * s, TOP + BOX.width * s + up * c, 0);
}

type Sounded = (sounds: MachineSounds) => void;
/** What is heard from a box, by what is in it. */
const ANSWERS: Record<StoryRide, Sounded> = {
  genesis: (sounds) => sounds.tock(2), dao: (sounds) => sounds.impact(0.05, 2, "glass"), kitties: (sounds) => sounds.meow(0.7), defi: (sounds) => sounds.pop(0.9),
  jpegs: (sounds) => sounds.thump(0.4), peg: (sounds) => sounds.ring(), merge: (sounds) => sounds.squeak(1.3), halt: (sounds) => sounds.boing(0.5, 1.2),
  weekend: (sounds) => sounds.rattle(3, 0.3, "wood"), letters: (sounds) => sounds.scrape(0.6), head: (sounds) => sounds.tock(7), locks: (sounds) => sounds.bell(0.4),
};
/** One of the boxes with something in it. */
interface Filled {
  thing: THREE.Object3D;
  ride: StoryRide;
  bulb: THREE.MeshStandardMaterial;
  /** Seconds since it was touched, and since a step nearby made it hop, with how high that was. */
  touched: number;
  shaken: number;
  high: number;
}

/** A row of boxes, each hooked on to the one before it and with one thing in it, and one at the end that is empty. Its origin is on the floor under that one. */
export class NextBox extends Machine {
  /** What can go into the empty one, and only that. */
  readonly offers: Carry[] = [];
  readonly labels: Carry[] = [];
  /** What is brought in the end, on two strings. Whoever brings it says where they are. */
  readonly tenth: THREE.Object3D;
  readonly strings: THREE.Object3D;
  /** Told what somebody has put in, and what they say that it was. */
  onPut: ((ride: StoryRide) => void) | null = null;
  onVerdict: ((verdict: Verdict) => void) | null = null;
  /** Whether nothing should hop. */
  isStill = false;
  /** Which of the boxes a lamp is on. */
  litBox: number | null = null;
  private readonly hinges: THREE.Group[];
  /** What is in the boxes, bulbs and all. */
  private readonly inside: THREE.Object3D[] = [];
  private readonly filled: Filled[] = [];
  private readonly lastBulb = bulbPaint(0);
  private readonly tags: THREE.Object3D[];
  private tagOnBox: THREE.Object3D | null = null;
  private readonly offered: readonly StoryRide[];
  private readonly player: Player;
  private isOpen = false;
  private isFull = false;
  /** Which of the three somebody has let go of before the hole, until it is through. */
  private goingIn: number | null = null;
  private isAsked = false;
  private verdict: Verdict | null = null;

  /** Everything it is made of. */
  static async make(): Promise<NextBoxParts> {
    const [shelf, boxes, front, things, tenth, strings, sticks, nothing, something] = await Promise.all([
      shelfAndStool(), Promise.all(Array.from({ length: BOXES }, (_, i) => boxOf(PAINTS[i % PAINTS.length]!, i))), frontOf(), Promise.all(STORY_RIDES.map((ride) => KEEPSAKES[ride]!.make())), boxOf(TENTH, BOXES), stringsOf(), Promise.all(PARTS.map(stickOf)), labelOf("nothing"), labelOf("something"),
    ]);
    return { shelf, boxes, front, things: new Map(STORY_RIDES.map((ride, i) => [ride, things[i]!])), tenth, strings, sticks, labels: { nothing, something } };
  }
  constructor(sounds: MachineSounds, { shelf, boxes, front, things, tenth, strings, sticks, labels }: NextBoxParts, player = NOBODY) {
    super(sounds);
    this.player = player;
    [this.tenth, this.strings] = [this.moving(tenth), this.moving(strings)];
    tenth.visible = strings.visible = false;
    this.group.add(shelf);
    const { offered, before } = thingsFor(player.keepsakes, player.read, player.put);
    this.offered = offered;
    for (const [ride, thing] of things) if (!offered.includes(ride) && !before.includes(ride)) scrap(thing);
    this.hinges = boxes.map((box, i) => {
      // It leans over on its lower left edge.
      const hinge = this.moving(new THREE.Group().add(box), ...boxAt(i).setX(boxAt(i).x - BOX.width / 2).toArray());
      box.position.x = BOX.width / 2;
      const bulb = i < PLAYERS_BOX ? bulbPaint(BULBS.usual) : this.lastBulb;
      const globe = new THREE.Mesh(BULB, bulb);
      globe.position.set(0, BOX.height - 0.075, 0.05);
      box.add(globe);
      this.inside.push(globe);
      this.grips.push({ id: `row-box-${i}`, verb: "press", clicks: "quiet", owner: "nobody", on: this.group, object: box, radius: 0.33, isWhole: true, within: TOUCHED_WITHIN, enabled: i < PLAYERS_BOX, onPress: () => this.answer(i) });
      const ride = before[i];
      if (!ride) return hinge;
      const thing = things.get(ride)!;
      box.add(thing);
      this.inside.push(thing);
      thing.position.set(0, FLOOR, 0.05);
      thing.rotation.y = LOOKS_ASIDE;
      thing.scale.multiplyScalar(THING_SCALE);
      this.filled.push({ thing, ride, bulb, ...LONG_AGO });
      return hinge;
    });
    boxes[PLAYERS_BOX]!.add(front);
    this.sockets.push({ id: "next-box", on: this.group, at: AT_HOLE, accepts: ({ id }) => this.isOpen && id.startsWith("first-") });
    this.sockets.push({ id: "verdict", on: this.group, at: new THREE.Vector3(0, LABEL.hung, LABEL.z), accepts: ({ id }) => this.isAsked && this.verdict === null && id.startsWith("verdict-") });
    this.tags = offered.map((ride, i) => this.moving(tagOf(PAGES[ride]!.found!, sticks[i]!), ...tagAt(i).toArray()));
    for (const [i, tag] of this.tags.entries()) tag.rotation.y = (i - 1) * TAG.turn;
    for (const [i, ride] of offered.entries()) {
      const object = things.get(ride)!;
      const { x, y } = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
      object.scale.multiplyScalar(Math.min(THING_SCALE, GOES_IN / Math.max(x, y, 0.01)));
      this.moving(object, ...onStool(i, ride === player.put || player.keepsakes.includes(ride)).toArray());
      const grip: Carry = {
        id: `first-${ride}`, verb: "carry", on: this.group, object, radius: 0.18, enabled: false, mass: 0.2, madeOf: KEEPSAKE_OF[ride], sockets: this.sockets,
        onDrop: (socket) => {
          if (!socket) return;
          this.close();
          this.putIn(i);
        },
      };
      this.offers.push(grip);
      this.grips.push(grip);
    }
    // Which of them is on the left is as good as chance.
    for (const [i, verdict] of (player.read % 2 === 0 ? (["nothing", "something"] as const) : (["something", "nothing"] as const)).entries()) {
      const object = this.moving(labels[verdict], ...labelAt(i).toArray());
      object.visible = false;
      const grip: Carry = {
        id: `verdict-${verdict}`, verb: "carry", on: this.group, object, radius: 0.2, enabled: false, mass: 0.1, madeOf: "box", sockets: this.sockets,
        onDrop: (socket) => {
          if (!socket) return;
          this.hang(verdict);
          this.sounds.bell(0.4);
          this.onVerdict?.(verdict);
        },
      };
      this.labels.push(grip);
      this.grips.push(grip);
    }
  }

  /** From now on something can go in. */
  open(): void {
    this.isOpen = true;
    for (const grip of this.offers) grip.enabled = true;
  }
  private close(): void {
    this.isOpen = false;
    for (const grip of this.offers) grip.enabled = false;
  }
  /** Somebody's thing is in the last of them. */
  get isFilled(): boolean {
    return this.isFull;
  }
  /** What goes in if the player doesn't choose: what they put in the last time, or the first there is. */
  get unlessTheyChoose(): Carry {
    return this.offers[Math.max(0, this.offered.indexOf(this.player.put!))]!;
  }
  /** As if somebody had put something in a while ago. What is on its way is there at once. */
  fill(): void {
    if (this.isFull) return;
    this.close();
    const i = this.goingIn ?? this.offers.indexOf(this.unlessTheyChoose);
    const thing = this.offers[i]!.object;
    this.stop(thing);
    this.playersBox.add(thing);
    thing.position.set(0, FLOOR, 0.05);
    thing.quaternion.identity();
    this.putTagIn(i, true);
    this.isInside(i);
  }
  private get playersBox(): THREE.Object3D {
    return this.hinges[PLAYERS_BOX]!.children[0]!;
  }
  private isInside(i: number): void {
    this.isFull = true;
    this.filled.push({ thing: this.offers[i]!.object, ride: this.offered[i]!, bulb: this.lastBulb, ...LONG_AGO });
    this.grips.find(({ id }) => id === `row-box-${PLAYERS_BOX}`)!.enabled = true;
  }
  /** Whatever it is, it goes in. */
  private putIn(i: number): void {
    const { object } = this.offers[i]!;
    this.goingIn = i;
    this.sounds.squeak(0.7);
    this.onPut?.(this.offered[i]!);
    this.send(object, new THREE.Vector3(0, TOP + FLOOR, 0.05), {
      seconds: GOES_THROUGH, hop: 0,
      then: () => {
        this.playersBox.attach(object);
        this.isInside(i);
        this.sounds.tock(PLAYERS_BOX);
        this.sounds.bell(0.4);
      },
    });
    this.putTagIn(i, this.isStill);
  }
  /** What it showed goes with it, and stands on the box from then on. */
  private putTagIn(i: number, isThere: boolean): void {
    const tag = this.tags[i]!;
    this.tagOnBox = tag;
    const there = new THREE.Vector3(0, TOP + BOX.height + (TAG.height / 2) * TAG.onBox + 0.01, -BOX.depth / 4);
    if (!isThere) return this.send(tag, there, { seconds: 0.7, hop: 0.15, wait: 0.15, turn: LEANS, then: () => this.playersBox.attach(tag) });
    this.stop(tag);
    tag.position.copy(there);
    tag.quaternion.copy(LEANS);
    tag.scale.setScalar(TAG.onBox);
    this.group.updateWorldMatrix(true, true);
    this.playersBox.attach(tag);
  }

  // ---- What it was ----

  /** Two labels come up at the edge of the shelf. Whatever stands before them moves over. */
  showLabels(): void {
    this.moveOver(this.isStill);
    for (const [i, { object }] of this.labels.entries()) {
      if (object.visible) continue;
      object.visible = true;
      if (this.isStill) continue;
      object.position.y -= LABEL.from;
      this.send(object, labelAt(i), { seconds: LABEL.comes, hop: 0.08, wait: i * LABEL.apart, then: () => this.sounds.tock(3) });
    }
  }
  /** The thing on the right of the stool goes where one is missing. */
  private moveOver(isAtOnce: boolean): void {
    const last = this.offers.at(-1)!;
    const free = this.offers.findIndex(({ object }) => object.parent !== this.group);
    if (free < 0 || last.object.parent !== this.group) return;
    for (const [object, to, turn] of [[last.object, onStool(free, false), new THREE.Quaternion()], [this.tags.at(-1)!, tagAt(free), turned(0, (free - 1) * TAG.turn)]] as const) {
      if (!isAtOnce) this.send(object, to, { turn });
      else (object.position.copy(to), object.quaternion.copy(turn));
    }
  }
  /** From now on one of them can be hung on the box. */
  ask(): void {
    this.isAsked = true;
    for (const label of this.labels) label.enabled = true;
  }
  /** Nobody has to say. */
  stopAsking(): void {
    this.isAsked = false;
    for (const label of this.labels) label.enabled = false;
  }
  get said(): Verdict | null {
    return this.verdict;
  }
  /** What the player has said hangs there for good. */
  private hang(verdict: Verdict): void {
    this.stopAsking();
    this.verdict = verdict;
    const { object } = this.labels.find(({ id }) => id === `verdict-${verdict}`)!;
    this.stop(object);
    object.visible = true;
    this.group.add(object);
    object.position.set(0, LABEL.hung, LABEL.z);
    object.quaternion.identity();
  }
  /** As they left it the last time. Whoever hasn't said still can. */
  hangAsBefore(): void {
    this.moveOver(true);
    const { verdict } = this.player;
    if (verdict) return this.hang(verdict);
    for (const { object } of this.labels) object.visible = true;
    this.ask();
  }

  // ---- What answers ----

  private answer(i: number): void {
    const box = this.filled[i];
    if (!box) return;
    box.touched = 0;
    ANSWERS[box.ride](this.sounds);
  }
  /** Something heavy has put its foot down, 0 to 1 near: all that stands in the boxes hops, the far end first. */
  shake(near: number): void {
    for (const [i, box] of this.filled.entries()) Object.assign(box, { shaken: -i * 0.03, high: near * HOPS.step });
  }
  private hop(box: Filled, dt: number): void {
    [box.touched, box.shaken] = [box.touched + dt, box.shaken + dt];
    const isLit = this.litBox !== null && this.filled[this.litBox] === box;
    const usual = box.bulb === this.lastBulb && this.verdict ? BULBS.said : BULBS.usual;
    const touch = 1 - clamp(box.touched / 0.8, 0, 1);
    box.bulb.emissiveIntensity = approach(box.bulb.emissiveIntensity, Math.max(usual, isLit ? BULBS.lit : 0, usual + (BULBS.touched - usual) * touch), touch > 0.9 ? 30 : 5, dt);
    const hopOf = (since: number) => (this.isStill ? 0 : Math.sin(clamp(since / HOPS.seconds, 0, 1) * Math.PI));
    const up = Math.max(hopOf(box.touched), hopOf(box.shaken) * box.high);
    box.thing.position.y = FLOOR + HOPS.high * up;
    if (box.touched < HOPS.seconds + 0.1) box.thing.rotation.z = this.isStill ? 0 : Math.sin(clamp(box.touched / HOPS.seconds, 0, 1) * Math.PI * 2) * HOPS.turns * 0.5;
  }
  /** Leans every box over to the left. `degrees` is asked for each, by how many are to the right of it. */
  lean(degrees: (along: number) => number): void {
    for (const [i, hinge] of this.hinges.entries()) hinge.rotation.z = THREE.MathUtils.degToRad(degrees(PLAYERS_BOX - i));
  }
  /** From so many metres away. What is in a box is a few pixels high from far off, and as much to draw as the box. */
  seenFrom(metres: number): void {
    for (const object of this.inside) object.visible = metres < SEEN_INSIDE;
  }
  override update(dt: number): void {
    super.update(dt);
    for (const box of this.filled) this.hop(box, dt);
    if (this.tagOnBox) this.tagOnBox.scale.setScalar(approach(this.tagOnBox.scale.x, TAG.onBox, 5, dt));
  }
  override dispose(): void {
    super.dispose();
    for (const { bulb } of this.filled) bulb.dispose();
    this.lastBulb.dispose();
  }
}
const bulbPaint = (emissiveIntensity: number) => new THREE.MeshStandardMaterial({ color: "#fff1cf", emissive: "#ffb347", emissiveIntensity, roughness: 0.4 });
/** Metres from which a box can be touched: all of them, from the wagon. */
const TOUCHED_WITHIN = 9;
const LONG_AGO = { touched: 9, shaken: 9, high: 0 };
/** Radians that the things in the boxes are turned, and how the card on the player's leans. */
const LOOKS_ASIDE = 0.2;
const LEANS = turned(-0.1);
/** On the stool, by its number from the left. What is the player's own stands a little nearer, where the lamp finds it. */
const onStool = (i: number, isOwn: boolean): THREE.Vector3 => new THREE.Vector3(STOOL.x + (i - 1) * STOOL.apart, STOOL.high + 0.035, STOOL.z + (i % 2) * 0.1 + (isOwn ? 0.05 : 0));
const tagAt = (i: number): THREE.Vector3 => onStool(i, false).add(new THREE.Vector3(0, TAG.over + TAG.height / 2, -TAG.behind));
const labelAt = (i: number): THREE.Vector3 => new THREE.Vector3((i === 0 ? -1 : 1) * LABEL.aside, LABEL.y, LABEL.z);
const FLOOR = 0.1 + 0.012;
/** In front of the hole, where things are let go of. */
const AT_HOLE = new THREE.Vector3(0, TOP + HOLE.y, BOX.depth / 2 + 0.16);
const BULB = new THREE.SphereGeometry(0.034, 18, 14);

/** Four walls and a floor, open to the front. */
async function boxOf(color: string, i: number): Promise<THREE.Group> {
  const { width, height, depth, wall } = BOX;
  const bench = new Workbench(`next box ${i}`);
  bench.add("paint", put(board(width, 0.1, depth, 0.012), 0, 0.05, 0), color, 0.7);
  bench.add("paint", put(board(width, wall, depth, 0.012), 0, height - wall / 2, 0), color, 0.7);
  bench.add("paint", put(board(width - 0.04, height - 0.08, wall, 0.008), 0, height / 2 + 0.02, -depth / 2 + wall / 2 + 0.006), PAINT.cream, 0.4);
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(wall, height - 0.02, depth, 0.012), side * (width / 2 - wall / 2), height / 2, 0), color, 0.7);
    // A hook and an eye: every box holds on to the one before it.
    bench.add("gold", put(plain(new THREE.TorusGeometry(0.03, 0.009, 8, 18)), side * (width / 2 + 0.016), 0.1, depth / 2 - 0.06, { turn: side < 0 ? 0 : Math.PI / 2 }), "#d9b04a");
  }
  bench.add("paint", put(lathed(0.016, 0.022, 0.03, 14, 0.004), 0, height - wall - 0.015, 0.05), PAINT.navy, 0.3);
  return bench.glue();
}
/** From two corners of a box up to one knot, which is where they are held. Its origin is on the floor of the box. */
function stringsOf(): Promise<THREE.Group> {
  const bench = new Workbench("strings of a box");
  for (const side of [-1, 1]) bench.add("knit", cord([[side * (BOX.width / 2 - 0.05), BOX.height, 0], [side * 0.14, HANGS_BY - 0.18, 0], [0, HANGS_BY, 0]], 0.014, 16), PAINT.red);
  return bench.add("knit", put(plain(new THREE.SphereGeometry(0.05, 14, 10), 0.2), 0, HANGS_BY, 0), PAINT.red).glue();
}
const nailAt = (x: number, y: number, z: number) => put(lathed(0.01, 0.006, 0.09, 10, 0.002), x, y, z, { tilt: Math.PI / 2 });
/** A sheet of card over the front of the box that is empty, with the hole. */
function frontOf(): Promise<THREE.Group> {
  const [w, h, y] = [BOX.width / 2 - 0.004, CARD.height / 2, HOLE.half];
  const middle = BOX.height - h;
  const sheet = new THREE.Shape([[-w, middle - h], [w, middle - h], [w, middle + h], [-w, middle + h]].map(([x, up]) => new THREE.Vector2(x, up)));
  // Nobody who cuts it by hand gets it straight.
  sheet.holes.push(new THREE.Path([[-1, -0.9], [-0.92, 1.02], [1.04, 0.9], [0.93, -1.04]].map(([x, up]) => new THREE.Vector2(x! * y, HOLE.y + up! * y))));
  return new Workbench("front of the next box").add("card", put(cutOut(sheet, CARD.thick, 0.003), 0, 0, BOX.depth / 2), "#d9a866").add("gold", nailAt(0, LABEL.hung + LABEL.nail - TOP, LABEL.z - 0.02), "#b9b2a2").glue();
}
/** The words of it in as many lines as there may be at most, all of them about as long. */
export function tagLines(found: string): string[] {
  for (let letters = Math.ceil(found.length / TAG.lines); ; letters++) {
    const lines = brokenLines(found, ({ length }) => length, letters);
    if (lines.length <= TAG.lines) return lines;
  }
}
const CREAM_CARD = { background: "#f6ecd0", ink: "#33271d" } as const;
const byHand = (size: number) => (text: string) => ({ text, size, font: FONTS.hand, weight: 400 });
const stickOf = () => new Workbench("stick of a card").add("paint", put(board(0.014, TAG.stick, 0.008, 0.002), 0, -TAG.stick / 2, -0.006), "#c99a62").glue();
function tagOf(found: string, stick: THREE.Object3D): THREE.Object3D {
  const { mesh } = new Label(tagLines(found).map(byHand(TAG.letters)), TAG.width, TAG.height, CREAM_CARD, 0.25);
  mesh.material.side = THREE.DoubleSide;
  return new THREE.Group().add(stick, mesh);
}
/** On a loop of red wool. Its origin is in the middle of the card. */
async function labelOf(verdict: Verdict): Promise<THREE.Group> {
  const { width, height, nail, letters } = LABEL;
  const loop = await new Workbench(`label ${verdict}`).add("card", put(board(width, height, 0.012, 0.004), 0, 0, -0.007), "#e8d8ae").add("knit", cord([[-0.09, height / 2 - 0.02, 0.004], [0, nail, -0.004], [0.09, height / 2 - 0.02, 0.004]], 0.007, 14), PAINT.red).glue();
  const { mesh } = new Label(VERDICTS[verdict].map(byHand(letters)), width - 0.02, height - 0.02, CREAM_CARD, 0.25);
  mesh.position.z = 0.002;
  return loop.add(mesh);
}
/** One long plank on legs, which ends where the first box does, and room for one more at the other end. Before it a stool for what could go in. */
async function shelfAndStool(): Promise<THREE.Group> {
  const bench = new Workbench("shelf of boxes");
  const [left, right] = [boxAt(0).x - BOX.width / 2, boxAt(BOXES).x + BOX.width / 2 + 0.16];
  bench.add("paint", put(board(right - left, 0.06, 0.66, 0.014), (left + right) / 2, TOP - 0.031, 0), PAINT.cream, 0.8);
  for (const x of [left + 0.2, (left + right) / 2, right - 0.2]) for (const z of [-0.24, 0.24]) bench.add("wood", put(lathed(0.04, 0.05, TOP - 0.05, 14, 0.004), x, (TOP - 0.05) / 2, z));
  for (const side of [-1, 1]) bench.add("gold", nailAt(side * LABEL.aside, LABEL.y + LABEL.nail, LABEL.z - 0.02), "#b9b2a2");
  const { x, z, high, radius } = STOOL;
  bench.add("paint", put(lathed(radius, radius - 0.02, 0.07, 40, 0.02), x, high, z), PAINT.blue, 0.8);
  for (let i = 0; i < 3; i++) bench.add("wood", put(lathed(0.03, 0.035, high, 14, 0.004), x + Math.cos(i * 2.1) * 0.28, high / 2 - 0.02, z + Math.sin(i * 2.1) * 0.28));
  return bench.glue();
}
