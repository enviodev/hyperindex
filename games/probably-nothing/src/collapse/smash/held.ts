import * as THREE from "three";
import type { GiantPart, Move, Place } from "./smashes.ts";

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

/** How a hand is turned whose forearm goes off this way, and whose back looks that way, both as x, y and z in the scene. */
export function reaching(arm: readonly [number, number, number], back: readonly [number, number, number]): Required<Pick<Place, "tilt" | "turn" | "lean">> {
  const z = new THREE.Vector3(...arm).normalize().negate();
  const x = new THREE.Vector3(...back).cross(z).normalize();
  const { x: tilt, y: turn, z: lean } = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z), "YZX");
  return { tilt, turn, lean };
}
type Reach = ReturnType<typeof reaching>;
/** Where the wrist of a hand of this size is, for its thumb and forefinger to meet there. */
export function pinching({ x, y, z }: Place, held: Reach, size: number): Place {
  const fingers = turned(held, [PINCH[0] * size, PINCH[1] * size, PINCH[2] * size]);
  return { x: x - fingers.x, y: y - fingers.y, z: z + fingers.z, ...held };
}
/** The hand that holds a thing by `grip`, as seen from the middle of the thing, wherever that goes. */
export const holding = <Part extends GiantPart>(moves: readonly Move<Part>[], grip: readonly [number, number, number], held: Reach, size: number): Pick<Move<"roomHand">, "at" | "to" | "ease">[] => moves.map(({ at, to, ease }) => {
  const from = turned(to, grip);
  return { at, ease, to: pinching({ x: to.x + from.x, y: to.y + from.y, z: to.z - from.z }, held, size) };
});
