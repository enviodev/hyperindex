import * as THREE from "three";
import type { Room } from "../life/tumble.ts";
import type { Somebody, Surroundings } from "../play/physics.ts";
import type { ThingRecord } from "../world/tunnel.ts";
import { COUNTS_FROM } from "./caught.ts";
import { QUIET_RIDES } from "./looks-of-rides.ts";
import type { Ride } from "./ride.ts";
import type { People } from "./rooms/people.ts";
import { roomToTumble } from "./sights/room-to-tumble.ts";

/** Metres that anybody can throw something. */
const THROWN_AT_MOST = 14;
/** What a toy bounces off, of a duck a metre tall: her body, and her head. */
const BALLS = [{ at: new THREE.Vector3(0, 0.3, 0), radius: 0.33 }, { at: new THREE.Vector3(0, 0.72, 0), radius: 0.29 }] as const;
/** The middle of her, for whoever throws at one. */
const MIDDLE = 0.42;

/** Where the ducks are that something can be thrown at. */
export const ducksNear = ({ people, z }: { people: Pick<People, "drawn">; z: number }): (Somebody & { at: THREE.Vector3 })[] =>
  people.drawn.flatMap(({ key, root, size }, id) => {
    const at = new THREE.Vector3().setFromMatrixPosition(root);
    return Math.abs(at.z - z) < THROWN_AT_MOST ? [{ id, key, root, balls: BALLS, at: at.setY(at.y + MIDDLE * size) }] : [];
  });
/** The first thing of a scene on the way from one place to another. */
export function sceneBetween(ride: Ride, from: THREE.Vector3, to: THREE.Vector3): { at: THREE.Vector3; normal: THREE.Vector3 } | null {
  const way = to.clone().sub(from);
  const ray = new THREE.Raycaster(from, way.clone().normalize(), 0, way.length());
  const [hit] = ride.sights.flatMap((sight) => sight.hitBy(ray) ?? []).sort((one, other) => one.distance - other.distance);
  return hit ? { at: hit.point, normal: hit.face!.normal.clone().transformDirection(hit.object.matrixWorld) } : null;
}
/** Radians that a duck rocks at most where people lost what they had. */
const QUIETLY = 0.15;
/** What there is room for round a duck now. Whoever is told about stays on her feet, and so does everybody on the rides where nobody laughs at anybody. */
export function roomOf(ride: Ride, key: string): Room {
  const { chapterLook, speaksOf } = ride;
  const isQuiet = QUIET_RIDES.includes(chapterLook);
  const { rocks, free } = roomToTumble(ride["goesAlong"] ? `envelope ${chapterLook}` : chapterLook, key);
  const isTold = speaksOf !== null && ride.sights.some((sight) => key.startsWith(`${sight["name"]} `) && sight.pointIn(sight.hall) === speaksOf);
  return { rocks: isQuiet ? rocks.map((most) => Math.min(most, QUIETLY)) : rocks, free: isQuiet || isTold ? [] : free };
}
/** What a thrown toy can hit. */
export const surroundingsOf = (ride: Ride): Surroundings => ({
  solidsNear: (z) => {
    const { tunnel } = ride;
    const hall = tunnel.hallAt(z)!.index;
    const onKnock = (record: ThingRecord) => ride.services.gfx.reducedMotion || ride.shelves.hop(record);
    const shelves = tunnel.halls.slice(Math.max(0, hall - 1), hall + 2).flatMap((one) => tunnel.solidsIn(one, onKnock));
    return [...shelves, ...ride.extras.flatMap((extra) => extra.solidsNear?.(z) ?? [])];
  },
  scenes: () => ride.sights.map((sight) => sight["group"]),
  ducks: () => ducksNear(ride),
  onDuck: (id, at, velocity) => ride.ducks.touch(id, { at, velocity, room: roomOf(ride, ride.people.drawn[id]!.key) }),
  aboard: () => ride.cart.wagon.gm9.hitAt.map((place) => ({
    ...place,
    onHit: (loose, speed) => {
      const { caught, looseToys, cart: { wagon: { gm9 } } } = ride;
      const toy = looseToys.toys.find((one) => one.loose === loose);
      const counts = toy && looseToys.arrived(toy) ? Math.max(speed, COUNTS_FROM) : speed;
      const from = loose.body.position.z < ride.z + place.at.z ? 1 : -1;
      if (caught) caught.hit(toy, counts, from);
      else if (counts >= COUNTS_FROM) gm9.knock(from);
    },
  })),
});
