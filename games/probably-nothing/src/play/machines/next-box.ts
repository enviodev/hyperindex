import * as THREE from "three";
import type { ChapterId } from "../../../shared/chapters.ts";
import { KEEPSAKES } from "../../cabin/furniture.ts";
import { approach } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { EMPTY_BOX_NOTE } from "../../story/notes.ts";
import { stickyNote } from "../../world/toys.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";
import { ROUND, roundBlock } from "./shape-sorter.ts";

type Carry = Extract<Grip, { verb: "carry" }>;

const BOX = { width: 0.68, height: 0.6, depth: 0.52, wall: 0.04 };
/** Turned a little, to whoever sits in the wagon. */
const FACES = 0.24;
const TOP = 0.92;
/** The box that is empty stands at the front, and each one before it is a step further back. */
const FRONT = new THREE.Vector3(-0.88, TOP, 0);
const STEP = new THREE.Vector3(-0.72, 0, -0.32);
const STOOL = { x: 0.8, high: 0.6, radius: 0.41, apart: 0.3 };
/** Where the stool goes when a child comes running. */
const PUSHED = { x: 4.1, z: -0.2 };
/** What is in there already: most of a row is taken, so that anybody can see what a box is for. */
const BEFORE = ["merge", "weekend"] as const satisfies readonly ChapterId[];
const PAINTS = [PAINT.teal, PAINT.red, PAINT.blue, PAINT.orange, PAINT.green] as const;
const THING_SCALE = 2.5;
/** What there is to put in, and how much wider the hole gets when it goes through. */
const THINGS = [{ id: "dao", stretch: 1.12 }, { id: "locks", stretch: 1.2 }, { id: "defi", stretch: 1.35 }] as const satisfies readonly { id: ChapterId; stretch: number }[];
type ThingId = (typeof THINGS)[number]["id"];
/** Everybody can see in the box, so this one is handed back out. */
const KEY = "locks" satisfies ThingId;
/** Somebody with a pair of scissors has cut a square into the front. */
const HOLE = { y: 0.335, half: 0.125 };
const CARD = { height: 0.5, thick: 0.022 };
/** Where the key hangs, and its ring above where it stands. */
const HOOK = new THREE.Vector3(0.06, 1.34, 0.1);
const RING = 0.115 * THING_SCALE;
/** The round one goes next. It is too big, until it has gone in. */
const BLOCK = { scale: 0.72, stretch: 1.5, leaves: 1.42 };
/** Above whatever it hangs over, out of sight behind the blankets. */
const HANGS_FROM = 3.8;
/** Seconds after something has landed in a box. */
const AFTER = { lit: 0.15, moves: 0.9, comes: 1.35, lands: 2.55 };
/** Seconds that the next box is empty until the round one looks at the hole, and at the player, and goes. */
const BLOCK_GOES = { looksAtHole: 0.5, looksAtYou: 1.6, goes: 2.7, seconds: 0.75, hop: 0.42 };
/** Seconds from in front of the hole to behind it. */
const GOES_THROUGH = 0.32;

interface Box {
  object: THREE.Group;
  bulb: THREE.MeshStandardMaterial;
  isLit: boolean;
  ropes: THREE.Object3D;
  /** Those that are full already have no front. */
  hole: Hole | null;
}
export interface NextBoxParts {
  table: THREE.Group;
  stool: THREE.Group;
  boxes: { object: THREE.Group; ropes: THREE.Group }[];
  fronts: THREE.Group[];
  before: THREE.Object3D[];
  block: THREE.Object3D;
  hand: THREE.Object3D;
  things: { id: ThingId; stretch: number; object: THREE.Object3D }[];
}

/** A crooked square hole in a sheet of card. Whatever is too big for it makes it bigger. */
class Hole {
  /** What it goes back to. */
  rests = 1;
  /** What goes through it right now makes it this much bigger. */
  pushed = 1;
  private size = 1;
  private readonly rim: { positions: THREE.BufferAttribute; at: number; x: number; y: number }[] = [];
  constructor(front: THREE.Object3D) {
    front.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      const positions = (part.geometry as THREE.BufferGeometry).getAttribute("position") as THREE.BufferAttribute;
      for (let at = 0; at < positions.count; at++) {
        const [x, y] = [positions.getX(at), positions.getY(at) - HOLE.y];
        if (Math.max(Math.abs(x), Math.abs(y)) < HOLE.half * 1.35) this.rim.push({ positions, at, x, y });
      }
    });
  }
  update(dt: number): void {
    const size = approach(this.size, Math.max(this.rests, this.pushed), 16, dt);
    if (Math.abs(size - this.size) < 1e-4) return;
    this.size = size;
    for (const { positions, at, x, y } of this.rim) {
      positions.setXY(at, x * size, HOLE.y + y * size);
      positions.needsUpdate = true;
    }
  }
}

/** A row of boxes, each with one thing in it, and an empty one at the end with a square hole. Put something in, and there is another empty one. */
export class NextBox extends Machine {
  override readonly grips: Carry[] = [];
  /** Shines inside whichever box was filled last. It casts no shadow, so it reaches no further than the box, and the next one looks empty. */
  readonly light = new THREE.PointLight("#ffd08a", 0, 0.8, 1.8);
  private readonly boxes: Box[];
  private readonly labels: Label[];
  private readonly note = stickyNote(EMPTY_BOX_NOTE);
  private readonly block: THREE.Object3D;
  /** Paper, and very polite. */
  private readonly hand: THREE.Object3D;
  /** The one at the front. */
  private front = BEFORE.length;
  private isOpen = false;
  /** Seconds since something landed in the one at the front, or since that one came down. */
  private since = 0;
  private isFull = false;
  private readonly stool: THREE.Group;
  /** The key has been in, and hangs on its hook. */
  private isKeyBack = false;

  /** Everything it is made of. */
  static async make(): Promise<NextBoxParts> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const make = (id: ChapterId) => KEEPSAKES[id]!.make();
    const [table, stool, boxes, fronts, before, block, hand, things] = await Promise.all([
      tableOf(), stoolOf(), Promise.all(PAINTS.map(boxOf)), Promise.all(PAINTS.slice(BEFORE.length).map(frontOf)), Promise.all(BEFORE.map(make)), roundBlock(), paperHand(), Promise.all(THINGS.map(async (thing) => ({ ...thing, object: await make(thing.id) }))),
    ]);
    return { table, stool, boxes, fronts, before, block, hand, things };
  }
  /** `number` is that of the box that is still empty. */
  constructor(sounds: MachineSounds, { table, stool, boxes, fronts, before, block, hand, things }: NextBoxParts, number: number) {
    super(sounds);
    this.group.add(table, stool);
    this.stool = stool;
    this.labels = boxes.map(({ object }, i) => {
      const label = new Label([{ text: (number + i - BEFORE.length).toLocaleString("en-US"), size: 104, font: FONTS.hand, weight: 400 }], 0.5, 0.104, { background: "#fbf0d4", ink: "#33271d" }, 0.2);
      label.mesh.position.set(0, 0.05, BOX.depth / 2 + 0.022);
      object.add(label.mesh);
      return label;
    });
    this.boxes = boxes.map(({ object, ropes }, i) => {
      const bulb = new THREE.MeshStandardMaterial({ color: "#fff1cf", emissive: "#ffb347", emissiveIntensity: 0, roughness: 0.4 });
      const globe = new THREE.Mesh(BULB, bulb);
      globe.position.set(0, BOX.height - 0.075, -0.05);
      object.add(globe, ropes);
      const isThere = i <= this.front;
      this.moving(object, ...(isThere ? this.place(i) : FRONT.clone().setY(TOP + HANGS_FROM)).toArray());
      object.rotation.y = FACES;
      object.visible = isThere;
      ropes.visible = !isThere;
      const front = fronts[i - BEFORE.length];
      if (front) object.add(front);
      return { object, bulb, isLit: i < this.front, ropes, hole: front ? new Hole(front) : null };
    });
    for (const [i, object] of before.entries()) this.putIn(this.boxes[i]!, object);
    this.block = this.moving(block, ...this.place(this.front - 1).add(new THREE.Vector3(0.02, BOX.height + ROUND * BLOCK.scale, -0.02)).toArray());
    block.scale.setScalar(BLOCK.scale);
    block.rotation.y = LOOKS.ahead;
    this.hand = this.moving(hand);
    hand.visible = false;

    this.note.scale.setScalar(0.58);
    this.note.position.set(FRONT.x - 0.02, 2.22, -0.37);
    this.note.rotation.set(-0.04, FACES * 0.6, 0.035);
    const keys = new Label([{ text: "KEYS", size: 88, font: FONTS.hand, weight: 400 }], 0.26, 0.095, { background: "#fbf0d4", ink: "#33271d" }, 0.2);
    keys.mesh.position.set(HOOK.x, HOOK.y + 0.12, HOOK.z - 0.046);
    this.labels.push(keys);
    stool.add(keys.mesh);
    this.group.add(this.note, this.light);

    this.sockets.push({ id: "next-box", on: this.group, at: AT_HOLE, accepts: ({ id }) => this.isOpen && id.startsWith("first-") });
    for (const [i, { id, stretch, object }] of things.entries()) {
      object.scale.multiplyScalar(THING_SCALE);
      this.moving(object, STOOL.x + (i - (things.length - 1) / 2) * STOOL.apart, STOOL.high + 0.035, 0.04 + (i % 2) * 0.1);
      this.grips.push({
        id: `first-${id}`, verb: "carry", on: this.group, object, radius: 0.14, enabled: false, mass: 0.2, sockets: this.sockets,
        onDrop: (socket) => {
          if (!socket) return;
          this.close();
          this.putThrough(object, stretch, () => (id === KEY ? this.handBack(object) : this.fill(object)));
        },
      });
    }
  }
  private place(i: number): THREE.Vector3 {
    return FRONT.clone().addScaledVector(STEP, this.front - i);
  }
  private putIn({ object: box }: Box, thing: THREE.Object3D): void {
    box.add(thing);
    thing.position.set(0, FLOOR, 0.02);
    thing.rotation.set(0, 0.2, 0);
    thing.scale.setScalar(THING_SCALE);
  }

  /** From now on something can go in. */
  open(): void {
    this.isOpen = true;
    for (const grip of this.grips) grip.enabled = !this.isKeyBack || grip.id !== `first-${KEY}`;
  }
  private close(): void {
    this.isOpen = false;
    for (const grip of this.grips) grip.enabled = false;
  }
  /** The player's go is in, or somebody else's was. */
  get isFilled(): boolean {
    return this.front > BEFORE.length || this.isFull;
  }
  /** The stool, what is left on it and the post for the key are in somebody's way. `share` is how far they have been pushed, from 0 to 1. */
  pushStoolAside(share: number): void {
    const { stool } = this;
    const [x, z] = [PUSHED.x * share, PUSHED.z * share];
    for (const { object } of this.grips) if (object.parent === this.group && object.position.y > 0.5 && object.position.x > -0.1) object.position.add(new THREE.Vector3(x - stool.position.x, 0, z - stool.position.z));
    stool.position.set(x, 0, z);
  }
  /** Another empty one has come down. */
  get hasNext(): boolean {
    return this.front > BEFORE.length;
  }
  /** The round one has been through, and nothing else will ever be too big. */
  get isHoleBigger(): boolean {
    return this.front > BEFORE.length + 1 || (this.hasNext && this.isFull);
  }
  /** Numbers of boxes that something is in, and whether the one at the front is empty. */
  get row(): { full: number; frontIsEmpty: boolean } {
    return { full: this.front + (this.isFull ? 1 : 0), frontIsEmpty: !this.isFull };
  }

  /** Whatever it is, it goes in. */
  private putThrough(thing: THREE.Object3D, stretch: number, then: () => void): void {
    const hole = this.boxes[this.front]!.hole!;
    hole.pushed = stretch;
    this.sounds.squeak(0.7);
    this.send(thing, FRONT.clone().add(IN_BOX).setY(TOP + (thing === this.block ? HOLE.y : FLOOR)), {
      seconds: GOES_THROUGH, hop: 0, turn: turned(0, FACES),
      then: () => {
        hole.pushed = 1;
        this.sounds.pop(0.7);
        then();
      },
    });
  }
  /** Not that one. Out it comes, and on to its hook. */
  private handBack(key: THREE.Object3D): void {
    const { hand } = this;
    const both = (at: THREE.Vector3, how: { seconds: number; hop: number; wait?: number }, then: () => void) => {
      this.send(key, at, { ...how, turn: turned(0, FACES) });
      this.send(hand, at.clone().add(HOLDS), { ...how, then });
    };
    hand.position.copy(key.position).add(HOLDS);
    hand.visible = true;
    both(AT_HOLE.clone().setZ(AT_HOLE.z + 0.12), { seconds: 0.5, hop: 0, wait: 0.7 }, () =>
      both(HOOK.clone().setY(HOOK.y - RING), { seconds: 0.8, hop: 0.05, wait: 0.35 }, () => {
        this.sounds.bell(0.5);
        this.isKeyBack = true;
        this.send(hand, AT_HOLE, {
          seconds: 0.6, hop: 0, wait: 0.35,
          then: () => this.send(hand, FRONT.clone().add(IN_BOX), { seconds: 0.25, hop: 0, then: () => {
            hand.visible = false;
            this.open();
          } }),
        });
      }));
  }
  private fill(thing: THREE.Object3D): void {
    this.boxes[this.front]!.object.attach(thing);
    this.isFull = true;
    this.since = 0;
    this.sounds.tock(this.front);
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before <= moment && this.since > moment;
    if (this.isFull) this.moveUp(at);
    // The last box stays empty, for whoever comes along.
    else if (this.front > BEFORE.length && this.front < this.boxes.length - 1) this.sendBlock(at, dt);
    for (const { hole } of this.boxes) hole?.update(dt);
    this.shine(dt);
  }
  /** It looks at the hole. It looks at you. */
  private sendBlock(at: (moment: number) => boolean, dt: number): void {
    const { block, since } = this;
    if (since < BLOCK_GOES.goes) block.rotation.y = approach(block.rotation.y, since < BLOCK_GOES.looksAtHole ? LOOKS.ahead : since < BLOCK_GOES.looksAtYou ? LOOKS.atHole : LOOKS.atYou, 7, dt);
    if (!at(BLOCK_GOES.goes)) return;
    this.sounds.boing(0.7, 1.2);
    this.send(block, AT_HOLE, {
      seconds: BLOCK_GOES.seconds, hop: BLOCK_GOES.hop, turn: turned(0, FACES),
      then: () => this.putThrough(block, BLOCK.stretch, () => {
        this.boxes[this.front]!.hole!.rests = BLOCK.leaves;
        this.fill(block);
      }),
    });
  }
  /** Everything takes a step back, and a new one comes down in front. */
  private moveUp(at: (moment: number) => boolean): void {
    if (at(AFTER.lit)) {
      this.boxes[this.front]!.isLit = true;
      this.sounds.bell(0.4);
    }
    if (at(AFTER.moves)) {
      this.sounds.creak(1.3);
      for (const [i, { object }] of this.boxes.entries()) if (i <= this.front) this.send(object, this.place(i).add(STEP), { seconds: 0.8, hop: 0.05, turn: turned(0, FACES), then: () => i === 0 && this.sounds.rattle(3, 0.2, "wood") });
      const { block } = this;
      if (block.parent === this.group) this.send(block, block.position.clone().add(STEP), { seconds: 0.8, hop: 0.05, turn: block.quaternion.clone() });
    }
    const next = this.boxes[this.front + 1]!;
    if (at(AFTER.comes)) {
      // Whoever cuts them has seen what the last one had to put up with.
      next.hole!.rests = this.boxes[this.front]!.hole!.rests;
      next.object.visible = true;
      this.send(next.object, FRONT, { seconds: AFTER.lands - AFTER.comes, hop: 0, turn: turned(0, FACES) });
    }
    if (!at(AFTER.lands)) return;
    this.sounds.thump();
    this.send(next.ropes, FRONT.clone().setY(TOP + HANGS_FROM), { seconds: 0.9, hop: 0, turn: turned(0, FACES), wait: 0.25, then: () => (next.ropes.visible = false) });
    this.front++;
    this.isFull = false;
    this.since = 0;
  }
  private shine(dt: number): void {
    const last = this.boxes[this.isFull ? this.front : this.front - 1]!;
    for (const { bulb, isLit } of this.boxes) bulb.emissiveIntensity = approach(bulb.emissiveIntensity, isLit ? 1.6 : 0, 5, dt);
    last.object.localToWorld(this.light.position.set(0, BOX.height * 0.8, 0.2));
    this.group.worldToLocal(this.light.position);
    this.light.intensity = approach(this.light.intensity, this.isFilled ? 0.7 : 0.9, 3, dt);
  }
  override dispose(): void {
    super.dispose();
    this.light.dispose();
    for (const label of this.labels) label.dispose();
    for (const { bulb } of this.boxes) bulb.dispose();
    this.note.material.map?.dispose();
    this.note.material.dispose();
  }
}
const UP = new THREE.Vector3(0, 1, 0);
const FLOOR = 0.1 + 0.012;
const IN_BOX = new THREE.Vector3(0, FLOOR, 0.02);
/** In front of the hole, where things are let go of. */
const AT_HOLE = FRONT.clone().add(new THREE.Vector3(0, HOLE.y, BOX.depth / 2 + 0.14).applyAxisAngle(UP, FACES));
/** Where the paper hand is, from whatever it holds. */
const HOLDS = new THREE.Vector3(0, RING, 0.04);
/** Which way the round one is turned. */
const LOOKS = { ahead: 0.5, atHole: 1.35, atYou: 0.62 };
const BULB = new THREE.SphereGeometry(0.034, 18, 14);

/** Four walls and a floor, open to the front, hanging on two strings until somebody lets go of them. */
async function boxOf(color: string, i: number): Promise<{ object: THREE.Group; ropes: THREE.Group }> {
  const { width, height, depth, wall } = BOX;
  const bench = new Workbench(`next box ${i}`);
  bench.add("paint", put(board(width, 0.1, depth, 0.012), 0, 0.05, 0), color, 0.7);
  bench.add("paint", put(board(width, wall, depth, 0.012), 0, height - wall / 2, 0), color, 0.7);
  bench.add("paint", put(board(width - 0.04, height - 0.08, wall, 0.008), 0, height / 2 + 0.02, -depth / 2 + wall / 2 + 0.006), PAINT.cream, 0.4);
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(wall, height - 0.02, depth, 0.012), side * (width / 2 - wall / 2), height / 2, 0), color, 0.7);
    // A hook and an eye: every box holds on to the one before it.
    bench.add("gold", put(plain(new THREE.TorusGeometry(0.026, 0.008, 8, 18)), side * (width / 2 + 0.014), 0.06, 0, { turn: side < 0 ? 0 : Math.PI / 2 }), "#d9b04a");
  }
  bench.add("paint", put(lathed(0.016, 0.022, 0.03, 14, 0.004), 0, height - wall - 0.015, -0.05), PAINT.navy, 0.3);
  const ropes = new Workbench(`ropes ${i}`);
  for (const side of [-1, 1]) {
    const x = side * (width / 2 - 0.06);
    ropes.add("knit", cord([[x, height - 0.01, 0], [x, height + 1, 0], [x * 0.96, height + 3.4, 0]], 0.009, 24), PAINT.red);
    ropes.add("knit", put(plain(new THREE.TorusGeometry(0.016, 0.009, 8, 14)), x, height + 0.012, 0, { tilt: 1.2 }), PAINT.red);
  }
  return { object: await bench.glue(), ropes: await ropes.glue() };
}

/** A sheet of card over the front of a box, with the hole. */
function frontOf(_color: string, i: number): Promise<THREE.Group> {
  const [w, h, y] = [BOX.width / 2 - 0.004, CARD.height / 2, HOLE.half];
  const middle = BOX.height - h;
  const sheet = new THREE.Shape([[-w, middle - h], [w, middle - h], [w, middle + h], [-w, middle + h]].map(([x, up]) => new THREE.Vector2(x, up)));
  // Nobody who cuts it by hand gets it straight.
  sheet.holes.push(new THREE.Path([[-1, -0.9], [-0.92, 1.02], [1.04, 0.9], [0.93, -1.04]].map(([x, up]) => new THREE.Vector2(x! * y, HOLE.y + up! * y))));
  return new Workbench(`front of box ${i}`).add("card", put(cutOut(sheet, CARD.thick, 0.003), 0, 0, BOX.depth / 2), "#d9a866").glue();
}
/** Four fingers, a thumb and a sleeve, cut out of paper. */
function paperHand(): Promise<THREE.Group> {
  const mitten = new THREE.Shape().moveTo(-0.07, -0.05).quadraticCurveTo(-0.1, 0.06, -0.05, 0.1).quadraticCurveTo(0.01, 0.13, 0.05, 0.08).quadraticCurveTo(0.07, 0.04, 0.065, 0.02).quadraticCurveTo(0.13, 0.05, 0.125, 0).quadraticCurveTo(0.11, -0.05, 0.05, -0.06).lineTo(-0.07, -0.05) as THREE.Shape;
  return new Workbench("paper hand").add("paper", cutOut(mitten, 0.012, 0.002), "#fff8e8").add("paper", put(board(0.15, 0.06, 0.016, 0.004), -0.01, -0.075, 0.006), PAINT.blue).glue();
}
/** A plank on legs for the row. The stool for what could go in it, and the post for the key, stand by themselves. */
async function tableOf(): Promise<THREE.Group> {
  const bench = new Workbench("table of boxes");
  const long = STEP.length() * PAINTS.length + 0.1;
  const middle = FRONT.clone().addScaledVector(STEP, (PAINTS.length - 1) / 2);
  const turn = Math.atan2(STEP.z, -STEP.x);
  bench.add("paint", put(board(long, 0.05, 0.68, 0.014), middle.x, TOP - 0.026, middle.z, { turn }), PAINT.yellow, 0.8);
  for (const end of [-1, 1]) for (const side of [-1, 1]) {
    const leg = new THREE.Vector3(end * (long / 2 - 0.16), 0, side * 0.22).applyAxisAngle(UP, turn).add(middle);
    bench.add("wood", put(lathed(0.034, 0.04, TOP - 0.05, 14, 0.004), leg.x, (TOP - 0.05) / 2, leg.z));
  }
  // The stick that the note is on.
  bench.add("wood", put(lathed(0.018, 0.018, 1.25, 12, 0.004), FRONT.x, TOP + 0.6, -0.4));
  return bench.glue();
}
function stoolOf(): Promise<THREE.Group> {
  const bench = new Workbench("stool");
  const { x, high, radius } = STOOL;
  // A hook of its own for the key.
  bench.add("paint", put(lathed(0.022, 0.026, HOOK.y + 0.16, 16, 0.006), HOOK.x, (HOOK.y + 0.16) / 2, HOOK.z - 0.09), PAINT.red, 0.5).add("paint", put(lathed(0.13, 0.15, 0.03, 30, 0.01), HOOK.x, 0.015, HOOK.z - 0.09), PAINT.red, 0.5);
  bench.add("paint", put(board(0.3, 0.13, 0.024, 0.02), HOOK.x, HOOK.y + 0.12, HOOK.z - 0.06), PAINT.cream, 0.4).add("gold", cord([[HOOK.x, HOOK.y + 0.05, HOOK.z - 0.07], [HOOK.x, HOOK.y + 0.02, HOOK.z - 0.01], [HOOK.x, HOOK.y + 0.012, HOOK.z + 0.03], [HOOK.x, HOOK.y + 0.05, HOOK.z + 0.05]], 0.009, 20), "#d9b04a");
  bench.add("paint", put(lathed(radius, radius - 0.02, 0.07, 40, 0.02), x, high, 0.04), PAINT.blue, 0.8);
  for (let i = 0; i < 3; i++) bench.add("wood", put(lathed(0.03, 0.035, high, 14, 0.004), x + Math.cos(i * 2.1) * 0.26, high / 2 - 0.02, 0.04 + Math.sin(i * 2.1) * 0.26));
  return bench.glue();
}
