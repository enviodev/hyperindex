import * as THREE from "three";
import { type Hall, type ThingRecord } from "../world/tunnel.ts";
import type { Ride } from "./ride.ts";

/** What happens in one chapter and nowhere else. */
export interface SetPiece {
  start?(ride: Ride): void;
  /** The cart has come into a hall. */
  enter?(ride: Ride, hall: Hall): void;
  update?(ride: Ride, dt: number): void;
  onRead?(ride: Ride, record: ThingRecord): void;
  /** The one true thing about the box of this hall that the wagon's screen says under the year, in plain words. */
  fact?(ride: Ride): string;
  /** Somebody has blown the whistle, so many times in a row. Never in a job, and never while somebody speaks. */
  answerWhistle?(inARow: number): void;
  /** Halls that nothing else is to happen in, first and last. Asked for once it has started. */
  readonly claims?: readonly [from: number, to: number] | null;
  /** The hands belong to what it has put in them. */
  readonly isHolding?: boolean;
  /** What it had put in the player's hand goes back. False if there was nothing. */
  putBack?(): boolean;
  dispose?(): void;
}

export const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};
export const at = (x: number, y: number, z: number, turn = 0, size = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), turn), new THREE.Vector3(size, size, size));
