import * as THREE from "three";
import type { ChapterId } from "../../../shared/chapters.ts";
import { KEEPSAKES } from "../../cabin/furniture.ts";
import { approach } from "../../engine/math.ts";
import { board, cord, cutOut, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Machine, type MachineSounds } from "./machine.ts";

type Carry = Extract<Grip, { verb: "carry" }>;

const BOX = { width: 0.66, height: 0.58, depth: 0.5, wall: 0.04 };
/** How high the shelf is that they stand on. */
const TOP = 0.92;
/** From the middle of one to the middle of the next. Leant over by as much as 26 degrees, they lie against each other and don't go through. */
const APART = 0.74;
/** What everybody has put in, one from each ride. The ninth is still empty. */
const BEFORE = ["genesis", "kitties", "jpegs", "locks", "merge", "halt", "weekend", "head"] as const satisfies readonly ChapterId[];
/** Which box is the player's, and how many there are before anybody else brings one. */
export const PLAYERS_BOX = BEFORE.length;
export const BOXES = BEFORE.length + 1;
/** What there is to put in. */
const THINGS = ["dao", "letters", "defi"] as const satisfies readonly ChapterId[];
const PAINTS = [PAINT.teal, PAINT.red, PAINT.blue, PAINT.orange, PAINT.green] as const;
/** The only one that somebody else has painted. */
const TENTH = PAINT.yellow;
const THING_SCALE = 2.5;
const STOOL = { x: -1.05, z: 1.25, high: 0.7, radius: 0.46, apart: 0.32 };
/** Somebody with a pair of scissors has cut a square into the front. */
const HOLE = { y: 0.32, half: 0.15 };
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
  before: THREE.Object3D[];
  things: THREE.Object3D[];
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

/** A row of boxes, each hooked on to the one before it and with one thing in it, and one at the end that is empty. Its origin is on the floor under that one. */
export class NextBox extends Machine {
  override readonly grips: Carry[] = [];
  /** What is brought in the end, on two strings. Whoever brings it says where they are. */
  readonly tenth: THREE.Object3D;
  readonly strings: THREE.Object3D;
  private readonly hinges: THREE.Group[];
  /** What is in the boxes, bulbs and all. */
  private readonly inside: THREE.Object3D[] = [];
  private readonly bulb = new THREE.MeshStandardMaterial({ color: "#fff1cf", emissive: "#ffb347", emissiveIntensity: 1.6, roughness: 0.4 });
  private readonly lastBulb = new THREE.MeshStandardMaterial({ color: "#fff1cf", emissive: "#ffb347", emissiveIntensity: 0, roughness: 0.4 });
  private isOpen = false;
  private isFull = false;

  /** Everything it is made of. */
  static async make(): Promise<NextBoxParts> {
    const make = (id: ChapterId) => KEEPSAKES[id]!.make();
    const [shelf, boxes, front, before, things, tenth, strings] = await Promise.all([
      shelfAndStool(), Promise.all(Array.from({ length: BOXES }, (_, i) => boxOf(PAINTS[i % PAINTS.length]!, i))), frontOf(), Promise.all(BEFORE.map(make)), Promise.all(THINGS.map(make)), boxOf(TENTH, BOXES), stringsOf(),
    ]);
    return { shelf, boxes, front, before, things, tenth, strings };
  }
  constructor(sounds: MachineSounds, { shelf, boxes, front, before, things, tenth, strings }: NextBoxParts) {
    super(sounds);
    [this.tenth, this.strings] = [this.moving(tenth), this.moving(strings)];
    tenth.visible = strings.visible = false;
    this.group.add(shelf);
    this.hinges = boxes.map((box, i) => {
      // It leans over on its lower left edge.
      const hinge = this.moving(new THREE.Group().add(box), ...boxAt(i).setX(boxAt(i).x - BOX.width / 2).toArray());
      box.position.x = BOX.width / 2;
      const globe = new THREE.Mesh(BULB, i < PLAYERS_BOX ? this.bulb : this.lastBulb);
      globe.position.set(0, BOX.height - 0.075, 0.05);
      box.add(globe);
      this.inside.push(globe);
      const thing = before[i];
      if (!thing) return hinge;
      box.add(thing);
      this.inside.push(thing);
      thing.position.set(0, FLOOR, 0.05);
      thing.rotation.y = 0.2;
      thing.scale.multiplyScalar(THING_SCALE);
      return hinge;
    });
    boxes[PLAYERS_BOX]!.add(front);
    this.sockets.push({ id: "next-box", on: this.group, at: AT_HOLE, accepts: ({ id }) => this.isOpen && id.startsWith("first-") });
    for (const [i, object] of things.entries()) {
      object.scale.multiplyScalar(THING_SCALE);
      this.moving(object, STOOL.x + (i - (things.length - 1) / 2) * STOOL.apart, STOOL.high + 0.035, STOOL.z + (i % 2) * 0.1);
      this.grips.push({
        id: `first-${THINGS[i]}`, verb: "carry", on: this.group, object, radius: 0.18, enabled: false, mass: 0.2, sockets: this.sockets,
        onDrop: (socket) => {
          if (!socket) return;
          this.close();
          this.putIn(object);
        },
      });
    }
  }

  /** From now on something can go in. */
  open(): void {
    this.isOpen = true;
    for (const grip of this.grips) grip.enabled = true;
  }
  private close(): void {
    this.isOpen = false;
    for (const grip of this.grips) grip.enabled = false;
  }
  /** Somebody's thing is in the last of them. */
  get isFilled(): boolean {
    return this.isFull;
  }
  /** As if somebody had put something in a while ago. */
  fill(): void {
    if (this.isFull) return;
    this.close();
    this.isFull = true;
    const thing = this.grips[0]!.object;
    this.stop(thing);
    this.hinges[PLAYERS_BOX]!.children[0]!.add(thing);
    thing.position.set(0, FLOOR, 0.05);
    thing.quaternion.identity();
  }
  /** Whatever it is, it goes in. */
  private putIn(thing: THREE.Object3D): void {
    this.sounds.squeak(0.7);
    this.send(thing, new THREE.Vector3(0, TOP + FLOOR, 0.05), {
      seconds: GOES_THROUGH, hop: 0,
      then: () => {
        this.hinges[PLAYERS_BOX]!.children[0]!.attach(thing);
        this.isFull = true;
        this.sounds.tock(PLAYERS_BOX);
        this.sounds.bell(0.4);
      },
    });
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
    this.lastBulb.emissiveIntensity = approach(this.lastBulb.emissiveIntensity, this.isFull ? 1.6 : 0, 5, dt);
  }
  override dispose(): void {
    super.dispose();
    for (const material of [this.bulb, this.lastBulb]) material.dispose();
  }
}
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
/** A sheet of card over the front of the box that is empty, with the hole. */
function frontOf(): Promise<THREE.Group> {
  const [w, h, y] = [BOX.width / 2 - 0.004, CARD.height / 2, HOLE.half];
  const middle = BOX.height - h;
  const sheet = new THREE.Shape([[-w, middle - h], [w, middle - h], [w, middle + h], [-w, middle + h]].map(([x, up]) => new THREE.Vector2(x, up)));
  // Nobody who cuts it by hand gets it straight.
  sheet.holes.push(new THREE.Path([[-1, -0.9], [-0.92, 1.02], [1.04, 0.9], [0.93, -1.04]].map(([x, up]) => new THREE.Vector2(x! * y, HOLE.y + up! * y))));
  return new Workbench("front of the next box").add("card", put(cutOut(sheet, CARD.thick, 0.003), 0, 0, BOX.depth / 2), "#d9a866").glue();
}
/** One long plank on legs, which ends where the first box does, and room for one more at the other end. Before it a stool for what could go in. */
async function shelfAndStool(): Promise<THREE.Group> {
  const bench = new Workbench("shelf of boxes");
  const [left, right] = [boxAt(0).x - BOX.width / 2, boxAt(BOXES).x + BOX.width / 2 + 0.16];
  bench.add("paint", put(board(right - left, 0.06, 0.66, 0.014), (left + right) / 2, TOP - 0.031, 0), PAINT.cream, 0.8);
  for (const x of [left + 0.2, (left + right) / 2, right - 0.2]) for (const z of [-0.24, 0.24]) bench.add("wood", put(lathed(0.04, 0.05, TOP - 0.05, 14, 0.004), x, (TOP - 0.05) / 2, z));
  const { x, z, high, radius } = STOOL;
  bench.add("paint", put(lathed(radius, radius - 0.02, 0.07, 40, 0.02), x, high, z), PAINT.blue, 0.8);
  for (let i = 0; i < 3; i++) bench.add("wood", put(lathed(0.03, 0.035, high, 14, 0.004), x + Math.cos(i * 2.1) * 0.28, high / 2 - 0.02, z + Math.sin(i * 2.1) * 0.28));
  return bench.glue();
}
