import * as THREE from "three";
import { type BodyId, NECK, posed, Troupe } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";
import { keepsItsColors } from "../../world/hall-light.ts";
import type { Workbench } from "../../world/workshop.ts";
import { crowdOf } from "../../play/machines/sum-checkers.ts";

export interface Person {
  x: number;
  y?: number;
  z: number;
  size: number;
  /** 0 faces whoever is coming. */
  turn?: number;
  tilt?: number;
  lean?: number;
  /** Below 0 it is flatter, and as much wider. */
  stretch?: number;
  /** The head by itself: round, and down. */
  looks?: number;
  nods?: number;
  color: THREE.Color;
  wood: THREE.Color;
}

const spare = new THREE.Matrix4();
/** The people of a room, who only do what it tells them. It draws them itself, for nobody else moves like this. */
export class People {
  readonly group: THREE.Group;
  private readonly troupe: Troupe;
  private readonly root = new THREE.Matrix4();
  private readonly head = new THREE.Matrix4();
  private constructor(troupe: Troupe) {
    this.troupe = troupe;
    this.group = troupe.group;
  }
  /** `inTheirOwnColors`: no paint gets on them. */
  static async load(wears: readonly BodyId[], { isPlain, inTheirOwnColors = false }: { isPlain: boolean; inTheirOwnColors?: boolean }): Promise<People> {
    const troupe = await Troupe.load(["body", "head", "contact", ...wears], isPlain);
    if (inTheirOwnColors) keepColors(troupe.group);
    return new People(troupe);
  }
  begin(): void {
    this.troupe.begin();
  }
  end(): void {
    this.troupe.end();
  }
  /** Returns where the head is, for a hat. */
  draw({ x, y = 0, z, size, turn = 0, tilt = 0, lean = 0, stretch = 0, looks = 0, nods = 0, color, wood }: Person): THREE.Matrix4 {
    const width = size / Math.sqrt(1 + stretch);
    posed(this.root, x, y, z, { tilt, turn, lean, size: [width, size * (1 + stretch), width] });
    this.troupe.add("body", this.root, color);
    this.head.multiplyMatrices(this.root, posed(spare, 0, NECK, 0, { tilt: nods, turn: looks }));
    this.troupe.add("head", this.head, wood);
    if (y < 0.1) this.troupe.addContact(x, z, 0.78 * size);
    return this.head;
  }
  /** Where something is that the last one drawn holds or wears. */
  on(what: "head" | "body", at: THREE.Matrix4): THREE.Matrix4 {
    return at.premultiply(what === "head" ? this.head : this.root);
  }
  wear(id: BodyId, matrix: THREE.Matrix4, color?: THREE.Color): void {
    this.troupe.add(id, matrix, color);
  }
  shadow(x: number, z: number, width: number, long = width): void {
    this.troupe.addContact(x, z, width, long);
  }
  dispose(): void {
    this.troupe.dispose();
  }
}

export function keepColors(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) node.material = keepsItsColors(node.material);
  });
}
/** Several of whatever is on a workbench. */
export async function several(bench: Workbench, count: number, { inTheirOwnColors = false } = {}): Promise<Crowd> {
  const crowd = crowdOf(await bench.glue(), count);
  if (inTheirOwnColors) keepColors(crowd.group);
  return crowd;
}
/** Seconds from 0 to 1 and what comes of it: up a little too far, and back. */
export const springs = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.cos(t * Math.PI * 2.5) * (1 - t) ** 2);
export const colors = (list: readonly string[]): THREE.Color[] => list.map((color) => new THREE.Color(color));
