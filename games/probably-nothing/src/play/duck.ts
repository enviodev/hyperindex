import * as THREE from "three";
import { place } from "../world/assets.ts";
import type { Wagon } from "../world/wagon.ts";

const HEIGHT = 0.16;
/** She looks round at whoever drives. */
const FACING = 0.35;

/** The duck. She rides on the television, and does what nobody else gets round to. */
export class Duck {
  readonly object: THREE.Object3D;
  private readonly seat: THREE.Vector3;
  private readonly satAt = new THREE.Vector3();

  static async load(wagon: Wagon): Promise<Duck> {
    return new Duck(wagon, new THREE.Group().add(await place("rubber_duck_toy", { height: HEIGHT })));
  }
  private constructor({ body, anchors }: Wagon, object: THREE.Object3D) {
    this.object = object;
    this.seat = anchors.perch.position;
    object.position.copy(this.satAt.copy(this.seat));
    object.rotation.y = FACING;
    body.add(object);
  }
  /** On a phone that is turned round the television makes room, and she goes along with it. */
  update(): void {
    this.object.position.add(this.seat).sub(this.satAt);
    this.satAt.copy(this.seat);
  }
}
