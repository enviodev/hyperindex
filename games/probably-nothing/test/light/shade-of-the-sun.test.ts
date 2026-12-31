import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import type { Gap } from "../../src/world/daylight.ts";
import type { ChosenPieces, Cone } from "../../src/world/chosen-pieces.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { line } from "../../src/world/line.ts";
import type { PackedKind } from "../../src/world/packed-hall.ts";
import { HALF_HALL } from "../../src/world/sunbeams.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { SOME_RIDES } from "../shared/some-rides.ts";

// The sun draws its own picture of the halls, for the shadows in its light. The daylight says how far that light reaches, and nothing else has to be in it.

interface Crowd {
  standing: readonly PackedKind[];
  inSunlight: number;
  copies: { sun: { count: number; matrices: THREE.BufferAttribute } };
  forSun: readonly THREE.InstancedMesh[];
}
const crowdsOf = ({ tunnel }: Ride): Crowd[] => {
  const { crowds, farCrowds, frames } = tunnel as unknown as Record<"crowds" | "farCrowds" | "frames", Map<unknown, ChosenPieces>>;
  return [crowds, farCrowds, frames].flatMap((kinds) => [...kinds.values()] as unknown as Crowd[]).filter(({ forSun }) => forSun.length > 0);
};
const trianglesIn = ({ index, attributes }: THREE.BufferGeometry): number => (index?.count ?? attributes["position"]!.count) / 3;
const trianglesOf = (ride: Ride): number => crowdsOf(ride).reduce((sum, { copies, forSun }) => sum + copies.sun.count * forSun.reduce((each, { geometry }) => each + trianglesIn(geometry), 0), 0);

/** Metres of the line round the wagon that the sun has shadows on. */
const SHADED = { behind: HALL_LENGTH, ahead: 3.5 * HALL_LENGTH };
const HIGH = 4;
/** Whether the shadow of a ball gets anywhere in the halls where shadows can be seen. */
function matters({ center, radius }: THREE.Sphere, way: THREE.Vector3, z: number, near: number): boolean {
  const at = new THREE.Vector3(), there = new THREE.Vector3();
  let from = near;
  for (let metres = 0; metres < 14; metres += 0.5) {
    line.toLine(at.copy(center).addScaledVector(way, metres), from, there);
    from = there.z;
    if (there.y < -radius) return false;
    if (Math.abs(there.x) < HALF_HALL + radius && there.y < HIGH + radius && there.z < z + SHADED.behind + radius && there.z > z - SHADED.ahead - radius) return true;
  }
  return false;
}
/** Those whose shadow is missed, by where they stand. */
function missed(ride: Ride, z: number, way: THREE.Vector3): number {
  const sphere = new THREE.Sphere(), place = new THREE.Vector3();
  let many = 0;
  for (const { standing, inSunlight, copies: { sun } } of crowdsOf(ride)) {
    const drawn = new Set(Array.from({ length: sun.count }, (_, i) => Array.from(sun.matrices.array.slice(i * 16, i * 16 + 15)).join()));
    for (const { spheres, matrices, count } of standing.slice(0, inSunlight)) for (let i = 0; i < count; i++) {
      if (drawn.has(Array.from(Float32Array.from(matrices.slice(i * 16, i * 16 + 15))).join())) continue;
      const near = place.fromArray(matrices, i * 16 + 12).z, each = spheres!.length / count;
      for (let j = i * each; j < (i + 1) * each; j += 4) if (matters(sphere.set(place.fromArray(spheres!, j), spheres![j + 3]!), way, z, near)) {
        many++;
        break;
      }
    }
  }
  return many;
}

/** Metres round the wagon in which every hole that the sun finds has its light, wherever the wagon was when it was asked which are near. */
const LIT = { behind: 8.5, ahead: 7 * HALL_LENGTH };
interface Holes {
  sunny: readonly Gap[];
  openings: readonly Gap[];
  rooms: readonly THREE.Box3[];
}
function litHoles({ daylight }: Ride, z: number): string[] {
  return (daylight as unknown as Holes).sunny.filter((hole) => hole.z < z + LIT.behind && hole.z > z - LIT.ahead).map((hole) => [hole.side, hole.x, hole.y, hole.z].join()).sort();
}
/** Whether they are those of somebody who asks for every picture, and none once there are no holes. */
function forgetsHoles(ride: Ride, z: number): boolean {
  const { daylight, camera } = ride, { openings: all, rooms } = daylight as unknown as Holes, kept = litHoles(ride, z), after = (openings: readonly Gap[]) => {
    daylight.setOpenings(openings, rooms);
    daylight.update(0, z, camera);
    return litHoles(ride, z).join(";");
  };
  const [none, fresh] = [after([]), after(all)];
  return none !== "" || kept.length === 0 || fresh !== kept.join(";");
}

const found: Record<string, { forgot: number; missed: number; least: number; saved: number; chosen: number; metres: number }> = {};
beforeAll(async () => {
  const world = await openWorld({ size: SCREENS.computer });
  for (const id of SOME_RIDES) {
    world.startAgain({ size: SCREENS.computer });
    const ride = await world.ride(id), [driver, camera] = [0, 1].map(() => new THREE.PerspectiveCamera(78, 1.6, 0.03, 900)) as [THREE.PerspectiveCamera, THREE.PerspectiveCamera], way = new THREE.Vector3(), told: Cone[] = [];
    const { sight } = ride.tunnel as unknown as { sight: { update(camera: THREE.Camera): void } };
    const end = ride.tunnel.endZ + 1;
    let [forgot, lost, halls, some, least] = [0, 0, 0, 0, 1];
    /** What stands in the sun once somebody has looked: the sun is one picture late. */
    const lookAt = (z: number, region: Cone | null) => {
      ride.tunnel.chosenFor(region);
      driver.position.set(0, 1.7, z);
      line.seeThrough(driver, camera);
      for (let i = 0; i < 2; i++) {
        ride.scene.updateMatrixWorld();
        sight.update(camera);
      }
      return trianglesOf(ride);
    };
    for (let z = 0, i = 0; z > end; z -= 0.75, i++) {
      ride.tunnel.update(0, z);
      ride.daylight.update(1 / 5, z, ride.camera);
      const { shadedBy, sun } = ride.daylight, last = told.at(-1);
      if (!last || last.reach !== shadedBy!.reach || !last.from.equals(shadedBy!.from)) told.push({ ...shadedBy!, from: shadedBy!.from.clone() });
      if (i % 11 > 0) continue;
      const all = lookAt(z, null), chosen = lookAt(z, shadedBy);
      lost += missed(ride, z, way.copy(sun.target.position).sub(sun.position).normalize());
      [halls, some, least] = [halls + all, some + chosen, Math.min(least, 1 - chosen / all)];
    }
    // And all the way back, with a little step before each look.
    for (let z = end + 14; z < 0; z += 7.3) {
      for (const at of [z - 0.2, z]) ride.daylight.update(0, at, ride.camera);
      forgot += Number(forgetsHoles(ride, z));
    }
    found[id] = { forgot, missed: lost, least, saved: 1 - some / halls, chosen: told.length, metres: -end };
    ride.dispose();
  }
}, 200_000);

test("nothing is left out whose shadow could be seen in the sun", () => {
  expect(Object.values(found).map((each) => each.missed)).toEqual(SOME_RIDES.map(() => 0));
});
test("light comes in through every hole that is near, on the way as well, and through none that is gone", () => {
  expect(Object.values(found).map(({ forgot }) => forgot)).toEqual(SOME_RIDES.map(() => 0));
});
test("the sun draws at least a tenth less than whole halls", () => {
  expect(Object.entries(found).filter(([, { saved, least }]) => saved < 0.1 || least < 0)).toEqual([]);
});
test("it is chosen again every few metres and not in every picture", () => {
  expect(Object.entries(found).filter(([, { chosen, metres }]) => metres / chosen < 2)).toEqual([]);
});
