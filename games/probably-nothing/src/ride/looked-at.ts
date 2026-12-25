import type * as THREE from "three";

/** How somebody looks along the line, in the world. */
export interface View {
  eye: THREE.Vector3;
  /** Which way the lamp shines, and which way the head is turned. */
  lamp: THREE.Vector3;
  middle: THREE.Vector3;
  isNarrow: boolean;
}

const DEGREE = Math.PI / 180;
/**
 * What counts as looking straight at a thing: the lamp is on it or right beside it, and it is near the middle of the
 * picture, close enough to be made out, and far enough ahead for a line about it to end before it is gone. Angles are to the edge of the thing. Any wider, and somebody
 * who only looks ahead hears about whatever stands beside the line.
 */
const STRAIGHT = { lamp: 3 * DEGREE, middle: { wide: 18 * DEGREE, narrow: 13 * DEGREE }, from: 3.5, to: 12 };
/** However large or near a thing is, it counts for no more than this. */
const MOST_ROOM = 8 * DEGREE;
/** Metres from the middle of a thing to its edge, if it doesn't say. */
export const USUAL_RADIUS = 0.7;

export function looksStraightAt({ eye, lamp, middle, isNarrow }: View, at: THREE.Vector3, radius = USUAL_RADIUS): boolean {
  const to = at.clone().sub(eye);
  const distance = to.length();
  if (distance < STRAIGHT.from || distance > STRAIGHT.to) return false;
  const room = Math.min(MOST_ROOM, Math.atan(radius / distance));
  return to.angleTo(lamp) - room <= STRAIGHT.lamp && to.angleTo(middle) - room <= STRAIGHT.middle[isNarrow ? "narrow" : "wide"];
}
