import * as THREE from "three";
import type { Surroundings } from "../play/physics.ts";
import type { ThingRecord } from "../world/tunnel.ts";
import { COUNTS_FROM } from "./caught.ts";
import type { Ride } from "./ride.ts";

/** Metres that anybody can throw something. */
const THROWN_AT_MOST = 14;
/** The part of a duck a metre tall that a toy bounces off. */
const DUCK_BODY = { up: 0.42, radius: 0.36 };

/** Where the ducks are that something can be thrown at. */
export const ducksNear = (ride: Ride): { id: number; at: THREE.Vector3; radius: number }[] =>
  ride.people.drawn.flatMap(({ root, size }, id) => {
    const at = new THREE.Vector3().setFromMatrixPosition(root);
    return Math.abs(at.z - ride.z) < THROWN_AT_MOST ? [{ id, at: at.setY(at.y + DUCK_BODY.up * size), radius: DUCK_BODY.radius * size }] : [];
  });
/** The first thing of a scene on the way from one place to another. */
export function sceneBetween(ride: Ride, from: THREE.Vector3, to: THREE.Vector3): ReturnType<Surroundings["sceneBetween"]> {
  const way = to.clone().sub(from);
  const ray = new THREE.Raycaster(from, way.clone().normalize(), 0, way.length());
  const [hit] = ride.sights.flatMap((sight) => sight.hitBy(ray) ?? []).sort((one, other) => one.distance - other.distance);
  return hit ? { at: hit.point, normal: hit.face!.normal.clone().transformDirection(hit.object.matrixWorld) } : null;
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
  ducks: () => ducksNear(ride),
  onDuck: (id) => ride.ducks.touch(id),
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
  sceneBetween: (from, to) => sceneBetween(ride, from, to),
});
