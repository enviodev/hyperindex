import * as THREE from "three";
import { SHELF_TOPS } from "../world/hall-plan.ts";
import { SHELF_THICK } from "../world/toys.ts";
import type { ThingRecord, Tunnel } from "../world/tunnel.ts";
import type { Grip, Hands } from "./hands.ts";
import { madeOfThing } from "./made-of.ts";
import { type Trick, trickOf } from "./tricks.ts";

type Carry = Extract<Grip, { verb: "carry" }>;
interface Shelved {
  grip: Carry;
  record: ThingRecord;
  /** Where the record says it is, and always will be. */
  home: THREE.Matrix4;
  /** What it does now, and for how many seconds it has. Null: it stands. */
  does: { trick: Trick; for: number } | null;
}
/** With more of them at once nobody knows which one was meant. Another waits for so many seconds, and then stays where it is. */
const TRICKS_AT_ONCE = { most: 2, waits: 0.4 };

const DRAWN_BY_THE_TUNNEL = new THREE.MeshBasicMaterial();

/**
 * The things on the shelves can be tugged at and never taken, and each does its trick when it has been read. The tunnel
 * draws them where their records say: this gives the hands an object to hold, and moves the record after it.
 */
export class Shelves {
  /** Somebody has pulled at one, and it is on its way back. */
  onTug: ((record: ThingRecord) => void) | null = null;
  /** One has begun to do its trick. */
  onTrick: ((trick: Trick, record: ThingRecord) => void) | null = null;
  private readonly isQuiet: boolean;
  private waiting: { record: ThingRecord; for: number }[] = [];
  private readonly scene: THREE.Scene;
  private readonly tunnel: Tunnel;
  private readonly hands: Hands;
  private readonly shelved = new Map<ThingRecord, Shelved>();
  private near = new Set<ThingRecord>();
  private nearHall = -1;

  constructor(parts: { scene: THREE.Scene; tunnel: Tunnel; hands: Hands; isQuiet: boolean }) {
    this.isQuiet = parts.isQuiet;
    this.scene = parts.scene;
    this.tunnel = parts.tunnel;
    this.hands = parts.hands;
  }

  /** Call it before `hands.update`, with the hall the wagon is in. */
  update(hallIndex: number, dt: number): void {
    if (hallIndex !== this.nearHall) {
      this.nearHall = hallIndex;
      this.near = new Set([hallIndex, hallIndex + 1].flatMap((index) => this.tunnel.halls[index]?.records.filter(({ thing }) => thing) ?? []));
    }
    const { near } = this;
    for (const record of near) if (!this.shelved.has(record)) this.shelve(record);
    const { waiting } = this;
    this.waiting = [];
    for (const { record, for: seconds } of waiting) if (seconds + dt <= TRICKS_AT_ONCE.waits && !this.begins(record)) this.waiting.push({ record, for: seconds + dt });
    for (const [record, shelved] of this.shelved) {
      if (!near.has(record) && this.hands.held !== shelved.grip && isSamePlace(record.matrix, shelved.home, 1e-5)) this.unshelve(shelved);
      else {
        this.move(shelved, dt);
        shelved.grip.object.updateMatrix();
        // Taking a place apart and putting it together again rounds it, and that is no reason to draw all of its kind anew.
        if (!isSamePlace(record.matrix, shelved.grip.object.matrix, 1e-6)) record.matrix.copy(shelved.grip.object.matrix);
      }
    }
  }
  /** So that it is plain which of them was meant: it does what only it does. */
  hop(record: ThingRecord): void {
    if (!this.begins(record) && !this.waiting.some((one) => one.record === record)) this.waiting.push({ record, for: 0 });
  }
  /** False: others are at it, and it may ask again. */
  private begins(record: ThingRecord): boolean {
    const shelved = this.shelved.get(record);
    if (!shelved || shelved.does || this.isInHand(shelved)) return true;
    if ([...this.shelved.values()].filter(({ does }) => does).length >= TRICKS_AT_ONCE.most) return false;
    shelved.does = { trick: trickUnderBoard(shelved.home, trickOf(record.thing, { isQuiet: this.isQuiet }), this.tunnel.shapesOf(record.thing!)), for: 0 };
    this.onTrick?.(shelved.does.trick, record);
    return true;
  }
  gripOf(record: ThingRecord): Grip | null {
    return this.shelved.get(record)?.grip ?? null;
  }
  dispose(): void {
    for (const shelved of this.shelved.values()) this.unshelve(shelved);
  }

  private shelve(record: ThingRecord): void {
    const shapes = this.tunnel.shapesOf(record.thing!);
    // It is still loading.
    if (shapes.length === 0) return;
    const object = new THREE.Object3D();
    object.name = record.data.label;
    const home = record.matrix.clone();
    home.decompose(object.position, object.quaternion, object.scale);
    for (const shape of shapes) {
      const part = new THREE.Mesh(shape, DRAWN_BY_THE_TUNNEL);
      part.visible = false;
      object.add(part);
    }
    this.scene.add(object);
    const grip: Carry = {
      id: `shelf-${record.hall}-${record.bay.side}-${record.bay.bay}`, on: this.scene, object, radius: 0.22, enabled: true,
      verb: "carry", mass: 1, madeOf: madeOfThing(record.thing!), sockets: [], elastic: true, owner: "nobody",
      onDrop: () => this.onTug?.(record),
    };
    this.hands.add(grip);
    this.shelved.set(record, { grip, record, home, does: null });
  }
  private unshelve({ grip, record, home }: Shelved): void {
    record.matrix.copy(home);
    this.hands.remove(grip);
    grip.object.removeFromParent();
    this.shelved.delete(record);
  }
  private isInHand({ grip }: Shelved): boolean {
    return this.hands.held === grip || this.hands.isMoving(grip);
  }
  private move(shelved: Shelved, dt: number): void {
    const { does, grip: { object }, home, record } = shelved;
    if (!does) return;
    does.for += dt;
    const share = does.for / does.trick.seconds;
    if (share >= 1 || this.isInHand(shelved)) shelved.does = null;
    if (this.isInHand(shelved)) return;
    poseOnShelf(home, does.trick, share, this.tunnel.shapesOf(record.thing!), object.matrix);
    object.matrix.decompose(object.position, object.quaternion, object.scale);
  }
}

/** Where something is in the middle of its trick that stands at `home`. Whichever way it is turned, it stands on its board and not in it, and below the next one: what has no room to jump doesn't, and what would knock its head is squeezed. */
export function poseOnShelf(home: THREE.Matrix4, trick: Trick, share: number, shapes: readonly THREE.BufferGeometry[], into: THREE.Matrix4): THREE.Matrix4 {
  if (share <= 0 || share >= 1) return into.copy(home);
  const { x, y, z, tilt, turn, lean, wide, tall } = trick.at(share);
  home.decompose(at, turned, size);
  into.compose(at, turned, size);
  const floor = lowestOf(shapes, into), ceiling = ceilingOver(into, shapes);
  at.add(by.set(x, 0, z).applyQuaternion(turned));
  turned.multiply(more.setFromEuler(euler.set(tilt, turn, lean, "YXZ")));
  size.multiply(by.set(wide, tall, wide));
  into.compose(at, turned, size);
  const high = highestOf(shapes, into) - lowestOf(shapes, into), room = ceiling - floor;
  if (high > room) {
    size.y *= Math.max(SQUEEZED, room / high);
    into.compose(at, turned, size);
  }
  const lowest = lowestOf(shapes, into);
  into.elements[13]! += floor - lowest + Math.max(0, Math.min(y, ceiling - floor - (highestOf(shapes, into) - lowest)));
  return into;
}
/** How flat a trick makes something at most, for lack of room. */
const SQUEEZED = 0.8;
/** Metres that something may stand above its own board, and that everything stays below the next one: planks sag. */
const [STANDS_WITHIN, CLEAR_OF_BOARD] = [0.1, 0.02];
function ceilingOver(home: THREE.Matrix4, shapes: readonly THREE.BufferGeometry[]): number {
  const next = SHELF_TOPS.find((top) => top > home.elements[13]! + STANDS_WITHIN);
  return next === undefined ? Infinity : Math.max(next - SHELF_THICK - CLEAR_OF_BOARD, highestOf(shapes, home));
}
const SIZES = [1, 0.8, 0.6, 0.4, 0.2];
const LOOKS = Array.from({ length: 12 }, (_, i) => (i + 0.5) / 12);
/** A trick that is as large as there is room for. */
export function trickUnderBoard(home: THREE.Matrix4, trick: Trick, shapes: readonly THREE.BufferGeometry[]): Trick {
  const ceiling = ceilingOver(home, shapes) + 1e-3;
  const fits = (size: number): boolean => LOOKS.every((share) => highestOf(shapes, poseOnShelf(home, trick.smaller(size), share, shapes, pose)) <= ceiling);
  return trick.smaller(SIZES.find(fits) ?? 0);
}
const highestOf = (shapes: readonly THREE.BufferGeometry[], at: THREE.Matrix4): number => -lowestOf(shapes, at, -1);
function lowestOf(shapes: readonly THREE.BufferGeometry[], { elements: m }: THREE.Matrix4, up: 1 | -1 = 1): number {
  let lowest = Infinity;
  for (const shape of shapes) {
    const { array, count } = shape.getAttribute("position");
    for (let i = 0; i < count * 3; i += 3) lowest = Math.min(lowest, up * (m[1]! * array[i]! + m[5]! * array[i + 1]! + m[9]! * array[i + 2]! + m[13]!));
  }
  return lowest;
}
const [at, size, by] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const [turned, more] = [new THREE.Quaternion(), new THREE.Quaternion()];
const euler = new THREE.Euler();
const pose = new THREE.Matrix4();

const isSamePlace = (one: THREE.Matrix4, other: THREE.Matrix4, within: number): boolean => one.elements.every((value, i) => Math.abs(value - other.elements[i]!) < within);
