// In a hall where nothing else comes along, sheets of paper lift a little before the wagon, and settle. Whether anybody sees that is asked in test/model/papers-in-the-draught.late.ts.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Ride } from "../src/ride/ride.ts";
import { load } from "../src/ride/extras/papers-in-the-draught.ts";
import { bookOf, isFree } from "../src/ride/hall-book.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { LOOKS } from "../src/ride/looks-of-rides.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());
const DT = 1 / 30;
/** What needn't ask whether it may: src/engine/one-at-a-time.ts. Radians, and metres. */
const SWAYS = { tilts: 15 * (Math.PI / 180), goes: 0.03 };
/** As many as the longest ride has. */
const HALLS = 11;
/** Of a sheet, from where it is held. */
const CORNERS = [[-0.12, 0], [0.12, 0], [-0.12, -0.33], [0.12, -0.33]].map(([x, z]) => new THREE.Vector3(x, 0, z));

async function along(look: string, speed: number, { reducedMotion = false } = {}) {
  const halls = new Map(Array.from({ length: HALLS }, (_, hall) => [hall, {}]));
  const ride = { z: 0, speed, scene: new THREE.Scene(), tunnel: { halls, style: STYLES[LOOKS[look as RideId].style] }, services: { gfx: { reducedMotion } } };
  const papers = await load(ride as unknown as Ride, look);
  if (!papers) return null;
  const mesh = ride.scene.children[0]!.children[0] as THREE.InstancedMesh;
  const lie = () => Array.from({ length: mesh.count }, (_, i) => {
    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(i, matrix);
    return { at: new THREE.Vector3().setFromMatrixPosition(matrix), up: new THREE.Vector3(0, 1, 0).transformDirection(matrix), way: new THREE.Vector3(0, 0, 1).transformDirection(matrix), corners: CORNERS.map((corner) => corner.clone().applyMatrix4(matrix)) };
  });
  papers.update(0);
  const first = lie();
  let [steepest, liftsAhead] = [0, true];
  for (; ride.z > -HALLS * HALL_LENGTH; ride.z -= speed * DT || 0.1) {
    papers.update(DT);
    for (const [i, { up, at }] of lie().entries()) {
      const tilt = up.angleTo(first[i]!.up);
      steepest = Math.max(steepest, tilt);
      // It is still ahead when it is highest.
      if (tilt > 0.2 && at.z > ride.z - 2) liftsAhead = false;
    }
  }
  const last = lie();
  const turned = last.map(({ way }, i) => way.angleTo(first[i]!.way));
  const goes = Math.max(...last.map(({ at }, i) => at.distanceTo(first[i]!.at)));
  papers.dispose();
  return { first, last, steepest, liftsAhead, flat: last.every(({ up }, i) => up.angleTo(first[i]!.up) < 1e-3), turned, goes };
}
test("a sheet lifts before the wagon, by less than it would have to ask for, lies flat again, and a little further round", async () => {
  const [rolls, creeps, still] = [await along("peg", 1.6), await along("peg", 0.3), await along("peg", 1.6, { reducedMotion: true })];
  expect({
    lifts: rolls!.steepest > 0.2 && rolls!.steepest < SWAYS.tilts, stays: rolls!.goes < SWAYS.goes, liftsAhead: rolls!.liftsAhead, isFlat: rolls!.flat, turned: rolls!.turned.every((angle) => angle > 0.1 && angle < SWAYS.tilts),
    aCreepingOne: creeps!.steepest < rolls!.steepest / 2, still: still!.steepest,
  }).toEqual({ lifts: true, stays: true, liftsAhead: true, isFlat: true, turned: true, aCreepingOne: true, still: 0 });
});
/** Halls without a scene in which somebody only rolled along. */
const EMPTY: Partial<Record<string, readonly number[]>> = { dao: [3], defi: [1, 4, 7], peg: [2, 4], merge: [3, 4], halt: [3, 5], weekend: [2, 4, 6], head: [1, 2, 3, 4, 6, 7], locks: [3, 4, 7, 8] };
test("a sheet never lies in a hall with a scene, on the track or on anything else, and the halls that were empty have some", async () => {
  const wrong: string[] = [];
  const halls: Record<string, readonly number[]> = {};
  for (const look of RIDES) {
    const papers = await along(look, 1.6);
    if (!papers) continue;
    halls[look] = [...new Set(papers.first.map(({ at: { z } }) => Math.floor(-z / HALL_LENGTH)))].filter((hall) => EMPTY[look]?.includes(hall));
    for (const { at: { x, z } } of papers.first) {
      const hall = Math.floor(-z / HALL_LENGTH);
      if (sightHalls(look).includes(hall)) wrong.push(`${look} ${hall}: before a scene`);
      if (Math.abs(x) < 0.85) wrong.push(`${look} ${hall}: on the track`);
      if (!isFree(bookOf(look, {}), { hall, side: x > 0 ? 1 : -1, into: -z - hall * HALL_LENGTH, x: Math.abs(x), radius: 0.15, tall: 0.1 })) wrong.push(`${look} ${hall}: on something`);
    }
  }
  expect({ wrong, halls }).toEqual({ wrong: [], halls: EMPTY });
});
test("a sheet lies on the floor that the ride has, with no corner in it or more than two fingers above it, before it has felt the wagon and after", async () => {
  const wrong: string[] = [];
  for (const look of RIDES) {
    const papers = await along(look, 1.6);
    for (const { corners } of papers ? [...papers.first, ...papers.last] : []) for (const { x, y, z } of corners) {
      const above = y - STYLES[LOOKS[look].style].floorAt(x, -z % HALL_LENGTH);
      if (above < 0 || above > 0.03) wrong.push(`${look}: ${above.toFixed(3)} m above the floor, at ${x.toFixed(1)}, ${(-z / HALL_LENGTH).toFixed(1)} halls in`);
    }
  }
  expect(wrong).toEqual([]);
});
