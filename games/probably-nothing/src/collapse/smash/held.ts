import * as THREE from "three";
import type { GiantPart, Move, Place } from "./smashes.ts";
import { IN_ROOM, PINCHES_AT } from "./the-giant.ts";

// Where somebody's fingers have to be, worked out from what they are doing. A place's z is the other way round than in the scene.

const turned = ({ tilt = 0, turn = 0, lean = 0 }: Pick<Place, "tilt" | "turn" | "lean">, at: readonly [number, number, number]): THREE.Vector3 => new THREE.Vector3(...at).applyEuler(new THREE.Euler(tilt, turn, lean, "YZX"));

/** The back of the pigeon, a little below where its feathers would be. */
const BACK: readonly [number, number, number] = [0, 1.98, -0.42];
const [X, Y, Z] = PINCHES_AT;
/** Between the tips of thumb and forefinger when they pinch, from the wrist of each of the giant's hands. */
const PINCHES = { rightHand: [X, Y, Z], leftHand: [-X, Y, Z], rightHandInRoom: [X * IN_ROOM, Y * IN_ROOM, Z * IN_ROOM], leftHandInRoom: [-X * IN_ROOM, Y * IN_ROOM, Z * IN_ROOM] } as const;
/** From the wrist in the room: the tip of the forefinger that pushes, and the thumb of the left hand as it lies flat. */
export const [PUSHING_TIP, LEFT_THUMB] = [[1.02, -0.38, 2.6], [-1.17, -0.3, 1.45]] as const;
/** From above, the arm away from whoever is looking. */
export const FROM_AHEAD = { tilt: 0.95, turn: -0.2, lean: 0 };
/** The hand that tips the pigeon along: it holds on to the pigeon's back, wherever that is. */
export const holdingPigeon = (moves: readonly Move<"pigeon">[]): Move<"rightHand">[] => moves.map(({ at, to, ease }) => {
  const [back, fingers] = [turned(to, BACK), turned(FROM_AHEAD, PINCHES.rightHand)];
  return { at, ease, pose: "pinches", to: { x: to.x + back.x - fingers.x, y: to.y + back.y - fingers.y, z: to.z - back.z + fingers.z, ...FROM_AHEAD } };
});

/** How a hand is turned whose forearm goes off this way, and whose back looks that way, both as x, y and z in the scene. */
export function reaching(arm: readonly [number, number, number], back: readonly [number, number, number]): Required<Pick<Place, "tilt" | "turn" | "lean">> {
  const z = new THREE.Vector3(...arm).normalize().negate();
  const x = new THREE.Vector3(...back).cross(z).normalize();
  const { x: tilt, y: turn, z: lean } = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z), "YZX");
  return { tilt, turn, lean };
}
type Reach = ReturnType<typeof reaching>;
/** Where the wrist is of a hand that has `part` of it there. */
export function having(part: readonly [number, number, number], { x, y, z }: Pick<Place, "x" | "y" | "z">, held: Reach): Place & Reach {
  const from = turned(held, part);
  return { x: x - from.x, y: y - from.y, z: z + from.z, ...held };
}
/** Where the wrist of this hand is, for its thumb and forefinger to meet there. */
export const pinching = (place: Place, held: Reach, hand: keyof typeof PINCHES): Place & Reach => having(PINCHES[hand], place, held);
/** The hand that holds a thing by `grip`, as seen from the middle of the thing, wherever that goes. */
export const holding = <Part extends GiantPart>(moves: readonly Move<Part>[], grip: readonly [number, number, number], held: Reach, hand: keyof typeof PINCHES): Pick<Move<"rightHandInRoom">, "at" | "to" | "ease">[] => moves.map(({ at, to, ease }) => {
  const from = turned(to, grip);
  return { at, ease, to: pinching({ x: to.x + from.x, y: to.y + from.y, z: to.z - from.z }, held, hand) };
});
