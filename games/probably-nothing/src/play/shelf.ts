import * as THREE from "three";
import type { ThingRecord, Tunnel } from "../world/tunnel.ts";
import type { Grip, Hands } from "./hands.ts";

type Carry = Extract<Grip, { verb: "carry" }>;
interface Shelved {
  grip: Carry;
  record: ThingRecord;
  /** Where the record says it is, and always will be. */
  home: THREE.Matrix4;
  /** The pictures of it: a place in the crowd of each of its parts. */
  drawn: { mesh: THREE.InstancedMesh; index: number }[];
}

const DRAWN_BY_THE_CROWD = new THREE.MeshBasicMaterial();

/**
 * The things on the shelves are transactions, so they can be tugged at and never taken. They are drawn
 * in crowds: this gives the hands an object to hold, and moves the thing's place in its crowd after it.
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
  update(hallIndex: number): void {
    if (hallIndex !== this.nearHall) {
      this.nearHall = hallIndex;
      this.near = new Set([hallIndex, hallIndex + 1].flatMap((index) => this.tunnel.halls[index]?.records.filter(({ thing }) => thing) ?? []));
    }
    const { near } = this;
    for (const record of near) if (!this.shelved.has(record)) this.shelve(record);
    for (const [record, shelved] of this.shelved) {
      if (!near.has(record) && this.hands.held !== shelved.grip && !this.hasMoved(shelved)) this.unshelve(shelved);
      else this.follow(shelved);
    }
  }
  gripOf(record: ThingRecord): Grip | null {
    return this.shelved.get(record)?.grip ?? null;
  }
  dispose(): void {
    for (const shelved of this.shelved.values()) this.unshelve(shelved);
  }

  private shelve(record: ThingRecord): void {
    const drawn = this.find(record.matrix);
    // Its crowd is still loading.
    if (drawn.length === 0) return;
    const object = new THREE.Object3D();
    object.name = record.data.label;
    const home = record.matrix.clone();
    home.decompose(object.position, object.quaternion, object.scale);
    for (const { mesh } of drawn) {
      const part = new THREE.Mesh(mesh.geometry, DRAWN_BY_THE_CROWD);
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
    this.shelved.set(record, { grip, record, home, drawn });
  }
  private unshelve({ grip, record, home }: Shelved): void {
    record.matrix.copy(home);
    this.hands.remove(grip);
    grip.object.removeFromParent();
    this.shelved.delete(record);
  }
  private hasMoved({ record, home }: Shelved): boolean {
    return record.matrix.elements.some((value, i) => Math.abs(value - home.elements[i]!) > 1e-5);
  }

  private follow(shelved: Shelved): void {
    const { grip, record } = shelved;
    const { object } = grip;
    object.updateMatrix();
    if (object.matrix.elements.every((value, i) => Math.abs(value - record.matrix.elements[i]!) < 1e-6)) return;
    // The crowds are filled again whenever a hall comes into sight, and then everybody's place changes.
    const isThere = shelved.drawn.length > 0 && shelved.drawn.every(({ mesh, index }) => index < mesh.count && isAt(mesh, index, record.matrix));
    if (!isThere) shelved.drawn = this.find(record.matrix);
    record.matrix.copy(object.matrix);
    for (const { mesh, index } of shelved.drawn) {
      mesh.setMatrixAt(index, object.matrix);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  private find(matrix: THREE.Matrix4): Shelved["drawn"] {
    const drawn: Shelved["drawn"] = [];
    this.tunnel.group.traverse((mesh) => {
      if (!(mesh instanceof THREE.InstancedMesh)) return;
      for (let index = 0; index < mesh.count; index++) if (isAt(mesh, index, matrix)) return void drawn.push({ mesh, index });
    });
    return drawn;
  }
}

function isAt(mesh: THREE.InstancedMesh, index: number, { elements }: THREE.Matrix4): boolean {
  const { array } = mesh.instanceMatrix;
  // The place first: that settles it for nearly all of them.
  for (const i of [12, 13, 14, 0, 1, 2, 4, 5, 6, 8, 9, 10]) if (array[index * 16 + i] !== Math.fround(elements[i]!)) return false;
  return true;
}
