import * as THREE from "three";
import { clamp, Random } from "../../engine/math.ts";
import { movingMaterial } from "../../engine/raytrace-surface.ts";
import { Crowd } from "../../world/assets.ts";
import { Workbench } from "../../world/workshop.ts";

/** How many come down each time, and over how many seconds: when it gets up over the wall, and with each step that it takes away. */
const SHAKEN = [{ at: 17.4, leaves: 26, over: 5 }, { at: 46.6, leaves: 12, over: 2 }, { at: 49.4, leaves: 9, over: 2 }] as const;
/** Metres of the den in which they come down, from how high, and how fast. */
const OVER_DEN = { aside: 6.2, near: -18, far: -24.4, high: 9, perSecond: 1.05 } as const;

interface Leaf {
  at: number;
  x: number;
  z: number;
  /** Where in its swing it starts, how far it lies turned, and how large it is. */
  swing: number;
  turn: number;
  size: number;
}
/** What something that brushes past the trees shakes from them. Each leaf stays where it has come down. */
export class FallingLeaves {
  readonly group: THREE.Group;
  private readonly crowd: Crowd;
  private readonly leaves: readonly Leaf[];

  static async load(): Promise<FallingLeaves> {
    return new FallingLeaves(await new Workbench("leaves").add("matt", new THREE.SphereGeometry(1, 8, 5).scale(0.085, 0.012, 0.17), "#c99a22").glue());
  }
  private constructor(shape: THREE.Group) {
    const random = new Random(9);
    this.leaves = SHAKEN.flatMap(({ at, leaves, over }) => Array.from({ length: leaves }, (_, i) => ({
      at: at + (i / leaves) * over, x: random.range(-OVER_DEN.aside, OVER_DEN.aside), z: random.range(OVER_DEN.far, OVER_DEN.near),
      swing: random.range(0, Math.PI * 2), turn: random.range(0, Math.PI * 2), size: random.range(0.75, 1.3),
    })));
    this.crowd = new Crowd({ parts: (shape.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]).map(({ geometry, material }) => ({ geometry, material: movingMaterial(material) })) }, this.leaves.length, false);
    this.group = this.crowd.group;
  }
  /** All of them, as they are at this second. */
  show(now: number): void {
    this.crowd.begin();
    for (const { at, x, z, swing, turn, size } of this.leaves) {
      if (now <= at) continue;
      const high = Math.max(0.03, OVER_DEN.high - (now - at) * OVER_DEN.perSecond);
      // It swings from side to side on its way, and less and less as it gets there.
      const swings = clamp(high / 1.5, 0, 1) * Math.sin(swing + (OVER_DEN.high - high) * 1.5);
      place.set(x + swings * 0.45, high, z);
      this.crowd.add(matrix.compose(place, way.setFromEuler(euler.set(swings * 0.3, turn, swings * 0.7)), scale.setScalar(size)));
    }
    this.crowd.end();
  }
  dispose(): void {
    this.group.removeFromParent();
    for (const { geometry } of this.crowd.meshes) geometry.dispose();
    this.crowd.dispose();
  }
}
const [matrix, place, way, euler, scale] = [new THREE.Matrix4(), new THREE.Vector3(), new THREE.Quaternion(), new THREE.Euler(), new THREE.Vector3()];
