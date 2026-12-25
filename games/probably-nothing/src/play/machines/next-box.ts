import * as THREE from "three";
import type { ChapterId } from "../../../shared/chapters.ts";
import { dashedBox, KEEPSAKES } from "../../cabin/furniture.ts";
import { approach } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { EMPTY_BOX_NOTE } from "../../story/notes.ts";
import { stickyNote } from "../../world/toys.ts";
import { board, cord, Label, PAINT, plain, put, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

type Carry = Extract<Grip, { verb: "carry" }>;

const BOX = { width: 0.68, height: 0.6, depth: 0.52, wall: 0.04 };
/** Turned a little, to whoever sits in the wagon. */
const FACES = 0.24;
const TOP = 0.92;
/** The box that is empty stands at the front, and each one before it is a step further back. */
const FRONT = new THREE.Vector3(-0.88, TOP, 0);
const STEP = new THREE.Vector3(-0.72, 0, -0.32);
const STOOL = { x: 0.8, high: 0.6, radius: 0.41, apart: 0.3 };
/** What is in there already: most of a row is taken, so that anybody can see what a box is for. */
const BEFORE = ["locks", "weekend"] as const satisfies readonly ChapterId[];
const PAINTS = [PAINT.teal, PAINT.red, PAINT.blue, PAINT.orange, PAINT.green] as const;
/** Whoever goes next, once the player has shown how. */
const NEXT_ONE = "merge" satisfies ChapterId;
const THING_SCALE = 2.5;
/** Above whatever it hangs over, out of sight behind the blankets. */
const HANGS_FROM = 3.8;
/** Seconds after something has landed in a box. */
const AFTER = { lit: 0.15, moves: 0.9, comes: 1.35, lands: 2.55 };
/** Seconds that the next box is empty until somebody hops into it, and what that takes. */
const NEXT_ONE_GOES = { waits: 1.5, seconds: 0.75, hop: 0.42 };

interface Box {
  object: THREE.Group;
  bulb: THREE.MeshStandardMaterial;
  isLit: boolean;
  ropes: THREE.Object3D;
}
export interface NextBoxParts {
  table: THREE.Group;
  boxes: { object: THREE.Group; ropes: THREE.Group }[];
  before: THREE.Object3D[];
  hamster: THREE.Object3D;
  things: { id: ChapterId; object: THREE.Object3D }[];
}

/** A row of boxes, each with one thing in it, and an empty one at the end. Put something in, and there is another empty one. */
export class NextBox extends Machine {
  override readonly grips: Carry[] = [];
  /** Shines inside whichever box was filled last. It casts no shadow, so it reaches no further than the box, and the next one looks empty. */
  readonly light = new THREE.PointLight("#ffd08a", 0, 0.8, 1.8);
  private readonly outline = dashedBox(0.26, 0.28, 0.2);
  private readonly boxes: Box[];
  private readonly labels: Label[];
  private readonly note = stickyNote(EMPTY_BOX_NOTE);
  private readonly hamster: THREE.Object3D;
  /** The one at the front. */
  private front = BEFORE.length;
  private isOpen = false;
  /** Seconds since something landed in the one at the front, or since that one came down. */
  private since = 0;
  private isFull = false;

  /** Everything it is made of. `kept` is what the player can choose from. */
  static async make(kept: readonly ChapterId[]): Promise<NextBoxParts> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const make = (id: ChapterId) => KEEPSAKES[id]!.make();
    const [table, boxes, before, hamster, things] = await Promise.all([
      tableOf(), Promise.all(PAINTS.map(boxOf)), Promise.all(BEFORE.map(make)), make(NEXT_ONE), Promise.all(kept.map(async (id) => ({ id, object: await make(id) }))),
    ]);
    return { table, boxes, before, hamster, things };
  }
  /** `number` is that of the box that is still empty. */
  constructor(sounds: MachineSounds, { table, boxes, before, hamster, things }: NextBoxParts, number: number) {
    super(sounds);
    this.group.add(table);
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
      return { object, bulb, isLit: i < this.front, ropes };
    });
    for (const [i, object] of before.entries()) this.putIn(this.boxes[i]!, object);
    this.boxes[this.front]!.object.add(this.outline);
    this.outline.position.set(0, FLOOR + 0.145, 0.02);
    this.outline.visible = false;

    this.hamster = this.moving(hamster, ...this.place(this.front - 1).add(new THREE.Vector3(0.02, BOX.height, -0.02)).toArray());
    hamster.scale.multiplyScalar(THING_SCALE);
    hamster.rotation.y = 0.5;

    this.note.scale.setScalar(0.58);
    this.note.position.set(FRONT.x - 0.02, 2.22, -0.37);
    this.note.rotation.set(-0.04, FACES * 0.6, 0.035);
    this.group.add(this.note, this.light);

    this.sockets.push({ id: "next-box", on: this.group, at: FRONT.clone().add(IN_BOX), accepts: ({ id }) => this.isOpen && id.startsWith("first-") });
    for (const [i, { id, object }] of things.entries()) {
      object.scale.multiplyScalar(THING_SCALE);
      this.moving(object, STOOL.x + (i - (things.length - 1) / 2) * STOOL.apart, STOOL.high + 0.035, 0.04 + (i % 2) * 0.1);
      this.grips.push({
        id: `first-${id}`, verb: "carry", on: this.group, object, radius: 0.14, enabled: false, mass: 0.2, sockets: this.sockets,
        onDrop: (socket) => {
          if (!socket) return;
          this.close();
          this.fill(object);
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
    this.isOpen = this.outline.visible = true;
    for (const grip of this.grips) grip.enabled = true;
  }
  private close(): void {
    this.isOpen = this.outline.visible = false;
    for (const grip of this.grips) grip.enabled = false;
  }
  /** The player's go is in, or somebody else's was. */
  get isFilled(): boolean {
    return this.front > BEFORE.length || this.isFull;
  }
  /** Another empty one has come down. */
  get hasNext(): boolean {
    return this.front > BEFORE.length;
  }
  /** Numbers of boxes that something is in, and whether the one at the front is empty. */
  get row(): { full: number; frontIsEmpty: boolean } {
    return { full: this.front + (this.isFull ? 1 : 0), frontIsEmpty: !this.isFull };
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
    else if (this.front > BEFORE.length && this.front < this.boxes.length - 1 && at(NEXT_ONE_GOES.waits)) {
      this.send(this.hamster, FRONT.clone().add(IN_BOX), { seconds: NEXT_ONE_GOES.seconds, hop: NEXT_ONE_GOES.hop, turn: turned(0, FACES), then: () => this.fill(this.hamster) });
      this.sounds.squeak(1.7);
    }
    this.shine(dt);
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
      const { hamster } = this;
      if (hamster.parent === this.group) this.send(hamster, hamster.position.clone().add(STEP), { seconds: 0.8, hop: 0.05, turn: hamster.quaternion.clone() });
    }
    const next = this.boxes[this.front + 1]!;
    if (at(AFTER.comes)) {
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
    last.object.localToWorld(this.light.position.set(0, BOX.height * 0.62, 0.12));
    this.group.worldToLocal(this.light.position);
    this.light.intensity = approach(this.light.intensity, this.isFilled ? 1.7 : 0.9, 3, dt);
  }
  override dispose(): void {
    super.dispose();
    this.light.dispose();
    for (const label of this.labels) label.dispose();
    for (const { bulb } of this.boxes) bulb.dispose();
    this.note.material.map?.dispose();
    this.note.material.dispose();
    this.outline.material.dispose();
  }
}
const FLOOR = 0.1 + 0.012;
const IN_BOX = new THREE.Vector3(0, FLOOR, 0.02);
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

/** A plank on legs for the row, and a stool for what could go in it. */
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

  const { x, high, radius } = STOOL;
  bench.add("paint", put(lathed(radius, radius - 0.02, 0.07, 40, 0.02), x, high, 0.04), PAINT.blue, 0.8);
  for (let i = 0; i < 3; i++) bench.add("wood", put(lathed(0.03, 0.035, high, 14, 0.004), x + Math.cos(i * 2.1) * 0.26, high / 2 - 0.02, 0.04 + Math.sin(i * 2.1) * 0.26));
  return bench.glue();
}
const UP = new THREE.Vector3(0, 1, 0);
