import * as THREE from "three";
import type { Move, Place } from "./smashes.ts";

// Where somebody's fingers have to be, worked out from what they are doing. A place's z is the other way round than in the scene.

const turned = ({ tilt = 0, turn = 0, lean = 0 }: Pick<Place, "tilt" | "turn" | "lean">, at: readonly [number, number, number]): THREE.Vector3 => new THREE.Vector3(...at).applyEuler(new THREE.Euler(tilt, turn, lean, "YZX"));

/** The back of the pigeon, a little below where its feathers would be. */
const BACK: readonly [number, number, number] = [0, 1.98, -0.42];
/** Between the tips of thumb and forefinger when they pinch: see `hand` in `giant.ts`. */
const PINCH: readonly [number, number, number] = [0.78, -1.05, 1.58];
/** From above, the arm away from whoever is looking. */
const FROM_ABOVE = { tilt: 1.02, turn: -0.35, lean: 0 };
/** The hand that tips the pigeon along: it holds on to the pigeon's back, wherever that is. */
export const holdingPigeon = (moves: readonly Move<"pigeon">[]): Move<"hand">[] => moves.map(({ at, to, ease }) => {
  const [back, fingers] = [turned(to, BACK), turned(FROM_ABOVE, PINCH)];
  return { at, ease, pose: "pinches", to: { x: to.x + back.x - fingers.x, y: to.y + back.y - fingers.y, z: to.z - back.z + fingers.z, ...FROM_ABOVE } };
});

/** Half as wide as the lid of the shoebox, and how high it is held. */
const RIM = { x: 2.75, y: 0.3, z: -1.5 };
/** A hand on one side of the lid, thumb inside. 1 is the right one. */
export const holdingLid = (moves: readonly Move<"lid">[], side: 1 | -1): (Omit<Move<"lid">, "pose"> & { pose: "pinches" })[] => moves.map(({ at, to, ease }) => {
  const held = { tilt: 0.95, turn: side * 0.5, lean: 0 };
  const [rim, fingers] = [turned(to, [side * RIM.x, RIM.y, RIM.z]), turned(held, [side * PINCH[0], PINCH[1], PINCH[2]])];
  return { at, ease, pose: "pinches", to: { x: to.x + rim.x - fingers.x, y: to.y + rim.y - fingers.y, z: to.z - rim.z + fingers.z, ...held } };
});

/** The tip of the forefinger of the right hand when it points. */
const TIP: readonly [number, number, number] = [0.8, 0, 2.56];
/** That hand, with its fingertip there. */
export function pointingAt({ x, y, z }: Place, held: Pick<Place, "tilt" | "turn">): Place {
  const tip = turned(held, TIP);
  return { x: x - tip.x, y: y - tip.y, z: z + tip.z, ...held };
}

/** From where a finger comes out of its hand to its tip. */
const FINGER = 1.8;
/** A finger that comes this far out of a hole, whichever way it points. */
export function throughHole(hole: Place, out: number, { tilt = 0, turn = 0 }: Pick<Place, "tilt" | "turn"> = {}): Place {
  const behind = turned({ tilt, turn }, [0, 0, FINGER - out]);
  return { x: hole.x - behind.x, y: hole.y - behind.y, z: hole.z + behind.z, tilt, turn };
}
