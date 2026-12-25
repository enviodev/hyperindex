import * as THREE from "three";
import type { Opening } from "./hall-plan.ts";

/**
 * How the sun comes into a ride. "broad" is a wide gold beam in every hall, for the morning. "usual" leaves out the calm
 * hall of every four, so that the next one is bright. "narrow" is a slim one in every second hall, for the quiet rides.
 */
export type Sunbeams = "broad" | "usual" | "narrow";
type Sunshine = "blazing" | "ordinary" | "calm";
/** Whether a hall has to have a hole that throws a beam across the line. Others may have one by chance. */
export const needsBeam = (beams: Sunbeams, index: number, sunshine: Sunshine): boolean => (beams === "broad" ? true : beams === "usual" ? sunshine !== "calm" : index % 2 === 1);

/** Half the width between the walls of a hall, about. */
export const HALF_HALL = 2.9;
interface Landing {
  /** Where the middle of the light arrives, in line space. */
  at: THREE.Vector3;
  isFloor: boolean;
  /** Metres that it has gone across the line on its way. */
  across: number;
}
/** What the light from the middle of a hole hits first: the floor, or a wall. `way` is where it goes, `low` how high the floor is, and `wall` how far the wall is. */
export function landingOf({ x, y, z }: Pick<Opening, "x" | "y" | "z">, way: THREE.Vector3, { low = 0, wall = HALF_HALL } = {}): Landing {
  const [toFloor, toWall] = [(y - low) / -way.y, (wall - Math.sign(way.x) * x) / Math.abs(way.x)];
  const metres = Math.min(toFloor, toWall);
  return { at: new THREE.Vector3(x, y, z).addScaledVector(way, metres), isFloor: toFloor < toWall, across: Math.abs(way.x) * metres };
}
/** Square metres of light that a hole lets through, seen from the sun. */
export const lightThrough = ({ side, width, height }: Pick<Opening, "side" | "width" | "height">, way: THREE.Vector3): number => width * height * Math.max(0, side === 0 ? -way.y : -side * way.x);

/** From here on it is a beam that a rider sees from two halls away, and not a spot. */
const CLEAR = { light: 0.7, across: 1.8 };
/** Whether the sun through this hole goes across the line in the middle distance, and arrives in a pool that can be seen. */
export function isClearBeam(hole: Opening, way: THREE.Vector3): boolean {
  return lightThrough(hole, way) >= CLEAR.light && landingOf(hole, way).across >= CLEAR.across;
}
