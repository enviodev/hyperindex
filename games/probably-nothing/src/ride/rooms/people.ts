import * as THREE from "three";
import { type BodyId, NECK, posed, Troupe } from "../../life/bodies.ts";
import { keepsItsColors } from "../../world/hall-light.ts";

/** Where an arm points, in radians away from hanging down: `out` to its own side, and past the shoulder up, and `fore` to the front. */
interface Arm {
  out?: number;
  fore?: number;
}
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
  /** The one at -x first. Only of those who were loaded with arms that move. */
  arms?: readonly [Arm, Arm];
  color: THREE.Color;
}

const SHOULDER = { x: 0.27, y: 0.4, z: 0.05 };
const spare = new THREE.Matrix4();
/** The people of a room, who only do what it tells them. It draws them itself, for nobody else moves like this. */
export class People {
  readonly group: THREE.Group;
  /** Everybody in this picture so far, and how each of them stands. */
  drawn: { dressedAs: Troupe["dressedAs"]; root: THREE.Matrix4; size: number }[] = [];
  /** How flat somebody has pressed each of them, in the same order. */
  readonly squash: number[] = [];
  private readonly troupe: Troupe;
  private readonly root = new THREE.Matrix4();
  private readonly head = new THREE.Matrix4();
  private constructor(troupe: Troupe) {
    this.troupe = troupe;
    this.group = troupe.group;
  }
  /** `inTheirOwnColors`: no paint gets on them. */
  static async load(wears: readonly BodyId[], { isPlain, isPlainlyDressed = false, inTheirOwnColors = false, moveTheirArms = false }: { isPlain: boolean; isPlainlyDressed?: boolean; inTheirOwnColors?: boolean; moveTheirArms?: boolean }): Promise<People> {
    const troupe = await Troupe.load([...(moveTheirArms ? (["bodyNoArms", "arm"] as const) : (["body"] as const)), "head", "contact", ...wears], isPlain);
    troupe.isPlainlyDressed = isPlainlyDressed;
    if (inTheirOwnColors) keepColors(troupe.group);
    return new People(troupe);
  }
  begin(): void {
    this.drawn = [];
    this.troupe.begin();
  }
  end(): void {
    this.troupe.end();
  }
  /** Returns where the head is, for a hat. */
  draw({ x, y = 0, z, size, turn = 0, tilt = 0, lean = 0, stretch: stretches = 0, looks = 0, nods = 0, arms, color }: Person): THREE.Matrix4 {
    const stretch = stretches + (this.squash[this.drawn.length] ?? 0);
    const width = size / Math.sqrt(1 + stretch);
    posed(this.root, x, y, z, { tilt, turn, lean, size: [width, size * (1 + stretch), width] });
    this.troupe.add(arms ? "bodyNoArms" : "body", this.root, color);
    this.drawn.push({ dressedAs: this.troupe.dressedAs, root: this.root.clone(), size });
    for (const [i, { out = 0, fore = 0 }] of (arms ?? []).entries()) {
      const side = i ? 1 : -1;
      this.troupe.add("arm", posed(spare, side * SHOULDER.x, SHOULDER.y, SHOULDER.z, { lean: side * out, tilt: -fore }).premultiply(this.root), color);
    }
    this.head.multiplyMatrices(this.root, posed(spare, 0, NECK, 0, { tilt: nods, turn: looks }));
    this.troupe.addHead(this.head);
    if (y < 0.1) this.troupe.addContact(x, z, 0.78 * size);
    return this.head;
  }
  wear(id: BodyId, matrix: THREE.Matrix4, color?: THREE.Color): void {
    this.troupe.add(id, matrix, color);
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
/** Seconds from 0 to 1 and what comes of it: up a little too far, and back. */
export const springs = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.cos(t * Math.PI * 2.5) * (1 - t) ** 2);
export const colors = (list: readonly string[]): THREE.Color[] => list.map((color) => new THREE.Color(color));
