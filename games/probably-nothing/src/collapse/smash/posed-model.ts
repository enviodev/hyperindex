import * as THREE from "three";
import { markMoving } from "../../engine/raytrace-surface.ts";
import { scrapWithPictures } from "../../world/workshop.ts";

// Something with joints, that is held in one of a few ways: the giant, and what it brings.

type Triple = readonly [x: number, y: number, z: number];
/** How a joint differs from the way it is made. Turns go about x, then z, then y, as in `put`. */
export interface Bend {
  tilt?: number;
  lean?: number;
  turn?: number;
  by?: Triple;
  size?: Triple;
}
interface Held {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}
/** Something with joints that can be held in a few ways. How it is held depends on nothing but the last call, so it can be shown at any time, forwards or backwards. */
export class PosedModel<Pose extends string> {
  /** Whoever puts it somewhere may only write its position, rotation and visibility. */
  readonly object: THREE.Object3D;
  /** What it takes along hangs here: a blanket on the toe, a radio between the fingertips, a robot on the magnet. */
  readonly carries: THREE.Object3D;
  private readonly joints: readonly { joint: THREE.Object3D; held: Record<Pose, Held> }[];

  constructor({ object, carries, joints, poses }: { object: THREE.Object3D; carries: THREE.Object3D; joints: Readonly<Record<string, THREE.Object3D>>; poses: Record<Pose, Readonly<Record<string, Bend>>> }) {
    [this.object, this.carries] = [object, carries];
    const names = Object.keys(poses) as Pose[];
    this.joints = Object.entries(joints).map(([name, joint]) => ({ joint, held: Object.fromEntries(names.map((pose) => [pose, bent(joint, poses[pose][name])])) as Record<Pose, Held> }));
    markMoving(object);
    this.pose(names[0]!);
  }
  pose(name: Pose): void {
    this.blend(name, name, 1);
  }
  /** `share` is how much of `to` there is, from 0 to 1. */
  blend(from: Pose, to: Pose, share: number): void {
    for (const { joint, held } of this.joints) {
      const [before, after] = [held[from], held[to]];
      joint.position.lerpVectors(before.position, after.position, share);
      joint.quaternion.slerpQuaternions(before.quaternion, after.quaternion, share);
      joint.scale.lerpVectors(before.scale, after.scale, share);
    }
  }
  dispose(): void {
    this.object.removeFromParent();
    scrapWithPictures(this.object);
  }
}
const bent = ({ position, quaternion, scale }: THREE.Object3D, { tilt = 0, lean = 0, turn = 0, by = [0, 0, 0], size = [1, 1, 1] }: Bend = {}): Held => ({
  position: position.clone().add(new THREE.Vector3(...by)),
  quaternion: quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, turn, lean, "YZX"))),
  scale: scale.clone().multiply(new THREE.Vector3(...size)),
});
/** Hangs a part from another by its hinge. */
export function hinged<T extends THREE.Object3D>(parent: THREE.Object3D, part: T, ...at: Triple): T {
  part.position.set(...at);
  parent.add(part);
  return part;
}
