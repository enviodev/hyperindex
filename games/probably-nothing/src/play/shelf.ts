import * as THREE from "three";
import type { ThingRecord, Tunnel } from "../world/tunnel.ts";
import type { Grip, Hands } from "./hands.ts";

type Carry = Extract<Grip, { verb: "carry" }>;
interface Shelved {
  grip: Carry;
  record: ThingRecord;
  /** Where the record says it is, and always will be. */
  home: THREE.Matrix4;
  /** Seconds since it began to hop. Null: it stands. */
  hopsFor: number | null;
}
/** What a thing does once somebody has read it: seconds, metres up, and how far it leans while it is there. */
const HOP = { seconds: 0.55, high: 0.1, leans: 0.16 };

const DRAWN_BY_THE_TUNNEL = new THREE.MeshBasicMaterial();

/**
 * The things on the shelves can be tugged at and never taken, and hop when they have been read. The tunnel
 * draws them where their records say: this gives the hands an object to hold, and moves the record after it.
 */
export class Shelves {
  /** Somebody has pulled at one, and it is on its way back. */
  onTug: ((record: ThingRecord) => void) | null = null;
  private readonly scene: THREE.Scene;
  private readonly tunnel: Tunnel;
  private readonly hands: Hands;
  private readonly shelved = new Map<ThingRecord, Shelved>();
  private near = new Set<ThingRecord>();
  private nearHall = -1;

  constructor(parts: { scene: THREE.Scene; tunnel: Tunnel; hands: Hands }) {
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
  /** So that it is plain which of them was meant. */
  hop(record: ThingRecord): void {
    const shelved = this.shelved.get(record);
    if (shelved && !this.isInHand(shelved)) shelved.hopsFor = 0;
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
      verb: "carry", mass: 1, sockets: [], elastic: true, owner: "nobody",
      onDrop: () => this.onTug?.(record),
    };
    this.hands.add(grip);
    this.shelved.set(record, { grip, record, home, hopsFor: null });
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
    if (shelved.hopsFor === null) return;
    const { grip: { object }, home } = shelved;
    shelved.hopsFor += dt;
    const share = shelved.hopsFor / HOP.seconds;
    const isOver = share >= 1 || this.isInHand(shelved);
    if (isOver) shelved.hopsFor = null;
    if (this.isInHand(shelved)) return;
    home.decompose(object.position, object.quaternion, object.scale);
    if (isOver) return;
    object.position.y += Math.sin(share * Math.PI) * HOP.high;
    object.rotateZ(Math.sin(share * Math.PI * 2) * HOP.leans);
  }
}

const isSamePlace = (one: THREE.Matrix4, other: THREE.Matrix4, within: number): boolean => one.elements.every((value, i) => Math.abs(value - other.elements[i]!) < within);
