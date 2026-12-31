// In a hall where nothing else comes along, a sheet of paper lifts a little before the wagon, and settles.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Ride } from "../src/ride/ride.ts";
import { load } from "../src/ride/extras/papers-in-the-draught.ts";
import { bookOf, isFree } from "../src/ride/hall-book.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());
const DT = 1 / 30;
/** What needn't ask whether it may: src/engine/one-at-a-time.ts. Radians. */
const SWAYS = 15 * (Math.PI / 180);

async function along(look: string, speed: number, { reducedMotion = false } = {}) {
  const halls = new Map(Array.from({ length: 12 }, (_, hall) => [hall, {}]));
  const ride = { z: 0, speed, scene: new THREE.Scene(), tunnel: { halls }, isClaimed: () => false, services: { gfx: { reducedMotion } } };
  const papers = await load(ride as unknown as Ride, look);
  if (!papers) return null;
  const mesh = ride.scene.children[0]!.children[0] as THREE.InstancedMesh;
  const lie = () => Array.from({ length: mesh.count }, (_, i) => {
    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(i, matrix);
    return { at: new THREE.Vector3().setFromMatrixPosition(matrix), up: new THREE.Vector3(0, 1, 0).transformDirection(matrix), way: new THREE.Vector3(0, 0, 1).transformDirection(matrix) };
  });
  papers.update(0);
  const first = lie();
  let [steepest, liftsAhead] = [0, true];
  for (; ride.z > -12 * HALL_LENGTH; ride.z -= speed * DT || 0.1) {
    papers.update(DT);
    for (const { up, at } of lie()) {
      const tilt = up.angleTo(new THREE.Vector3(0, 1, 0));
      steepest = Math.max(steepest, tilt);
      // It is still ahead when it is highest.
      if (tilt > 0.2 && at.z > ride.z - 2) liftsAhead = false;
    }
  }
  const last = lie();
  const turned = last.map(({ way }, i) => way.angleTo(first[i]!.way));
  papers.dispose();
  return { first, steepest, liftsAhead, flat: last.every(({ up }) => up.y > 1 - 1e-6), turned };
}
test("a sheet lifts before the wagon, by less than it would have to ask for, lies flat again, and a little further round", async () => {
  const [rolls, creeps, still] = [await along("peg", 1.6), await along("peg", 0.3), await along("peg", 1.6, { reducedMotion: true })];
  expect({
    halls: rolls!.first.map(({ at }) => Math.floor(-at.z / HALL_LENGTH)),
    lifts: rolls!.steepest > 0.2 && rolls!.steepest < SWAYS, liftsAhead: rolls!.liftsAhead, isFlat: rolls!.flat, turned: rolls!.turned.every((angle) => angle > 0.1 && angle < SWAYS),
    aCreepingOne: creeps!.steepest < rolls!.steepest / 2, still: still!.steepest,
  }).toEqual({ halls: [2, 4, 8, 9, 10, 11], lifts: true, liftsAhead: true, isFlat: true, turned: true, aCreepingOne: true, still: 0 });
});
test("a sheet never lies in a hall with a scene, on the track or on anything else, and there is one on every ride with empty halls", async () => {
  const wrong: string[] = [];
  const many: Record<string, number> = {};
  for (const look of RIDES) {
    const papers = await along(look, 1.6);
    if (!papers) continue;
    many[look] = papers.first.length;
    for (const { at: { x, z } } of papers.first) {
      const hall = Math.floor(-z / HALL_LENGTH);
      if (sightHalls(look).includes(hall)) wrong.push(`${look} ${hall}: before a scene`);
      if (Math.abs(x) < 0.85) wrong.push(`${look} ${hall}: on the track`);
      if (!isFree(bookOf(look, {}), { hall, side: x > 0 ? 1 : -1, into: -z - hall * HALL_LENGTH, x: Math.abs(x), radius: 0.15, tall: 0.1 })) wrong.push(`${look} ${hall}: on something`);
    }
  }
  expect({ wrong, rides: Object.keys(many) }).toEqual({ wrong: [], rides: ["dao", "defi", "peg", "merge", "halt", "weekend", "head", "locks"] });
});
