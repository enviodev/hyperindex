import * as THREE from "three";
import { daylightUniforms } from "../../world/daylight.ts";
import { DUST_PICTURES, drawnAt, dustPicture, type DustPicture, secondsOf, standsUntil } from "../../world/dust-pictures.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import { line } from "../../world/line.ts";
import type { LoadExtra } from "../extras.ts";
import type { Ride } from "../ride.ts";

/** Metres from the wagon to where it falls apart: nearer than that it is beside the picture, and further off it would be hidden by the bend of the line for too much of its time. It is 100 pixels tall on a phone there. */
export const FALLS_APART = { from: 3.4, to: 4.4 } as const;

/** Now and then the specks in a sunbeam come together, and for a moment there is something. Nobody ever says a word about it. */
export const load: LoadExtra = async (ride, look) => {
  const pictures = DUST_PICTURES.filter((picture) => picture.ride === look).map((picture) => ({ picture, at: middleOf(picture) }));
  if (pictures.length === 0) return null;
  let on: { at: THREE.Vector3; hole: THREE.Vector3; seconds: number; isStill: boolean } | null = null;
  dustPicture.clear();
  return {
    update(dt) {
      if (on) on.seconds += dt;
      else for (const { picture, at } of pictures) {
        const hole = holeOf(ride, picture, at), isStill = ride.services.gfx.reducedMotion;
        if (!hole || placeOf(hole) < 0 || !isBeforeTheEyes(ride, at, picture.metres, standsUntil(isStill))) continue;
        if (!ride.attention.asks({ kind: "dust-picture", id: picture.what, seconds: secondsOf(isStill), side: picture.side, isOnce: true })) continue;
        dustPicture.choose(picture);
        on = { at, hole, seconds: 0, isStill };
        break;
      }
      if (!on) return;
      const { amount, light, sunk } = drawnAt(on.seconds, on.isStill);
      dustPicture.show(placeOf(on.hole), { x: on.at.x, y: on.at.y - sunk, z: on.at.z }, amount, light);
      if (on.seconds < secondsOf(on.isStill)) return;
      on = null;
      dustPicture.clear();
    },
    dispose: () => dustPicture.clear(),
  };
};

const middleOf = ({ at: { x, y, into }, hall }: DustPicture): THREE.Vector3 => new THREE.Vector3(x, y, -hall * HALL_LENGTH - into);
/** Its hall may have several on that side. The light of the nearest falls on it. */
function holeOf({ tunnel }: Ride, { hall, side }: DustPicture, at: THREE.Vector3): THREE.Vector3 | null {
  const holes = tunnel.openings.filter((opening) => opening.hall === hall && opening.side === side).sort((one, other) => Math.abs(one.z - at.z) - Math.abs(other.z - at.z));
  return holes[0] ? new THREE.Vector3(holes[0].x, holes[0].y, holes[0].z) : null;
}
/** Which of the holes near the wagon it is just now, for the light. Less than 0: it is none of them. */
const placeOf = ({ x, y, z }: THREE.Vector3): number => daylightUniforms.uHoles.value.findIndex((hole) => hole.w > 0 && Math.abs(hole.x - x) + Math.abs(hole.y - y) + Math.abs(hole.z - z) < 1e-3);

const corner = new THREE.Vector3();
/** Whether all of it will be in the picture until it falls apart, so many seconds from now, if the wagon goes on as it does. */
function isBeforeTheEyes({ z, speed, fast, services: { gfx: { camera } } }: Ride, at: THREE.Vector3, metres: number, seconds: number): boolean {
  const rolls = speed * seconds, away = z - at.z - rolls;
  if (fast || away < FALLS_APART.from || away > FALLS_APART.to) return false;
  for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const comes of [0, rolls]) {
    line.toWorld(corner.set(at.x + x * metres, at.y + y * metres, at.z + comes), corner).project(camera);
    if (Math.abs(corner.x) > 1 || Math.abs(corner.y) > 1 || corner.z > 1) return false;
  }
  return true;
}
