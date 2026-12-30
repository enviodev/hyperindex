import * as THREE from "three";
import type { Ride } from "../../src/ride/ride.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { LightOnPaper } from "../light/lens-on-paper.ts";
import { readsSince } from "../light/run-shader.ts";

/** How many textures are read for one dot of a wall between three lit lamps, before the picture is put together: its shader is run there, and counts. */
export function readsOfAWall(ride: Ride): number {
  const { halls } = ride.tunnel, levels = halls.map(({ level }) => level);
  for (const hall of halls) hall.level = 1;
  ride.tunnel.update(0, ride.z);
  const at = new THREE.Vector3(-ride.tunnel.style.wall, 1.5, -1.5 * HALL_LENGTH);
  readsSince();
  LightOnPaper.of(ride, new THREE.Vector3(0, -1, 0)).lit({ paint: [0.5, 0.5, 0.5], at, normal: new THREE.Vector3(1, 0, 0), eye: new THREE.Vector3(0, 1.55, at.z + 4), isOnLine: true });
  const reads = readsSince();
  for (const [i, hall] of halls.entries()) hall.level = levels[i]!;
  ride.tunnel.update(0, ride.z);
  return reads;
}
