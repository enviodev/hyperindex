import * as THREE from "three";
import { clamp } from "../../engine/math.ts";
import { posed } from "../../life/bodies.ts";
import type { Crowd } from "../../world/assets.ts";

/** One of very many, on its way to where it will lie. Places are metres from the middle of the line, with the wagon at z = 0. */
export interface Drop {
  from: THREE.Vector3;
  to: THREE.Vector3;
  turn: { tilt: number; turn: number; lean: number };
  /** Seconds after the first of them, and how long it is in the air. */
  leaves: number;
  seconds: number;
  /** Metres that it goes up on its way. */
  hop: number;
  size: number;
  color: THREE.Color;
}
const SQUASH = 0.28;
const LANDS_SECONDS = 0.3;

/** What takes a machine that stands beside the line, and turned, to the wagon's own place on it. */
export const besideTheWagon = (machine: THREE.Object3D, z: number): THREE.Matrix4 => new THREE.Matrix4().compose(machine.position, machine.quaternion, machine.scale).invert().multiply(new THREE.Matrix4().makeTranslation(0, 0, z));

const matrix = new THREE.Matrix4();
const at = new THREE.Vector3();
/** Adds everybody who is on the way or has landed. Nobody works out what bumps into what: each knows its place from the start. `turnOf` is for whoever looks round afterwards. */
export function pour(crowd: Crowd, drops: readonly Drop[], since: number, frame: THREE.Matrix4, isStill: boolean, turnOf = (drop: Drop): number => drop.turn.turn): void {
  for (const drop of drops) {
    const age = since - drop.leaves;
    if (age < 0) continue;
    const t = clamp(age / drop.seconds, 0, 1);
    at.lerpVectors(drop.from, drop.to, t);
    // Thrown up, it slows down. Dropped, it gets faster.
    at.y = drop.from.y + (drop.to.y - drop.from.y) * (drop.hop > 0 ? t : t * t) + 4 * drop.hop * t * (1 - t);
    const landed = clamp((age - drop.seconds) / LANDS_SECONDS, 0, 1);
    const flat = t < 1 || isStill ? 0 : Math.sin(landed * Math.PI) * SQUASH * (1 - landed);
    const size = drop.size * Math.min(1, 0.3 + age * 5);
    const { tilt, lean } = drop.turn;
    crowd.add(matrix.multiplyMatrices(frame, posed(new THREE.Matrix4(), at.x, at.y, at.z, { tilt, lean, turn: turnOf(drop) + (isStill ? 0 : (1 - t) * 4), size: [size * (1 + flat * 0.6), size * (1 - flat), size * (1 + flat * 0.6)] })), drop.color);
  }
}
