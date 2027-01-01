import * as THREE from "three";
import { expect, test } from "vitest";
import { poseOnShelf, trickUnderBoard } from "../../src/play/shelf.ts";
import { type Trick, trickOf } from "../../src/play/tricks.ts";
import { QUIET_RIDES } from "../../src/ride/looks-of-rides.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import { TAG } from "../../src/world/hall-plan.ts";
import { isJokeThing } from "../../src/world/joke-things.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
/** What the tunnel keeps to itself. */
interface Inside {
  pack(hall: object): { pieces: { kind: unknown; matrix: THREE.Matrix4 }[] };
  crowds: Map<unknown, { meshes: { geometry: THREE.BufferGeometry }[] }>;
}
const MOMENTS = Array.from({ length: 60 }, (_, i) => (i + 0.5) / 60);
/** Metres that planks may be uneven by, and metres around a thing in which there is anything to bump into. */
const [UNEVEN, AROUND] = [0.012, 1.5];
/** Without them, a hall is as it was: they hang on a string, are painted on something, or are light. */
const NOT_IN_THE_WAY = ["tagBulb", "bulb", "lampBulb", "sticker", "string"];

/** Every corner of a thing, once. */
function cornersOf(shapes: readonly THREE.BufferGeometry[]): THREE.Vector3[] {
  const known = new Map<string, THREE.Vector3>();
  for (const shape of shapes) {
    const position = shape.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const corner = new THREE.Vector3().fromBufferAttribute(position, i);
      known.set(corner.toArray().map((value) => value.toFixed(2)).join(), corner);
    }
  }
  return [...known.values()];
}
/** What a thing goes into that it wasn't in where it stands, and whether it comes before its own tag for a driver on the way there. */
function wrongWith(ride: Ride, record: ThingRecord, trick: Trick): string[] {
  const { pack, crowds } = ride.tunnel as unknown as Inside, wrong = new Set<string>();
  const shapes = ride.tunnel.shapesOf(record.thing!), corners = cornersOf(shapes);
  const around = pack.call(ride.tunnel, ride.tunnel.halls[record.hall]!).pieces.flatMap(({ kind, matrix }) => {
    if (kind === record.thing || NOT_IN_THE_WAY.includes(kind as string) || new THREE.Vector3().setFromMatrixPosition(matrix).distanceTo(record.position) > AROUND) return [];
    const box = new THREE.Box3();
    for (const { geometry } of crowds.get(kind)?.meshes ?? []) box.union(new THREE.Box3().setFromBufferAttribute(geometry.getAttribute("position") as THREE.BufferAttribute));
    const size = new THREE.Vector3().setFromMatrixScale(matrix);
    return [{ kind, box: box.expandByVector(new THREE.Vector3(-UNEVEN / size.x, -UNEVEN / size.y, -UNEVEN / size.z)), toIt: matrix.clone().invert() }];
  });
  const pose = new THREE.Matrix4(), at = new THREE.Vector3(), from = new THREE.Vector3();
  const inside = (matrix: THREE.Matrix4) => around.map(({ box, toIt }) => {
    const whole = new THREE.Matrix4().multiplyMatrices(toIt, matrix);
    return corners.filter((corner) => box.containsPoint(at.copy(corner).applyMatrix4(whole))).length;
  });
  const before = inside(record.matrix), toTag = record.tag.clone().invert();
  const hides = (matrix: THREE.Matrix4) => [3, 6, 10].map((metres) => {
    from.set(0, 1.72, record.position.z + metres).applyMatrix4(toTag);
    const whole = new THREE.Matrix4().multiplyMatrices(toTag, matrix);
    return corners.filter((corner) => {
      at.copy(corner).applyMatrix4(whole);
      if (at.z <= 0 || at.z >= from.z) return false;
      at.lerpVectors(from, at, from.z / (from.z - at.z));
      return Math.abs(at.x) < TAG.width / 2 && Math.abs(at.y) < TAG.height / 2;
    }).length;
  });
  const hidden = hides(record.matrix);
  for (const share of MOMENTS) {
    poseOnShelf(record.matrix, trick, share, shapes, pose);
    // Two corners of a hundred are a crumb.
    for (const [i, now] of inside(pose).entries()) if (now > before[i]! + corners.length / 50) wrong.add(`goes into ${typeof around[i]!.kind === "string" ? around[i]!.kind : "its neighbour"}`);
    for (const [i, now] of hides(pose).entries()) if (now > hidden[i]! + corners.length / 50) wrong.add("comes before its tag");
  }
  return [...wrong].map((what) => `${record.data.thing} ${trick.kind} ${ride.chapter.id} ${record.hall} ${what}`);
}

/** Metres that a corner of it has to go for anybody to see it from the wagon, except where nobody laughs. */
const SEEN = 0.02;
const FAULTS = { sideways: { x: 0.6 }, off: { z: 0.5 } };
const HALF_TIMES = MOMENTS.filter((_, i) => i % 3 === 0);
/** Whether some corner of it has gone so far. */
function isFarFromHome({ tunnel }: Ride, { thing, matrix }: ThingRecord, trick: Trick, share: number, least: number): boolean {
  const shapes = tunnel.shapesOf(thing!), pose = poseOnShelf(matrix, trick, share, shapes, new THREE.Matrix4());
  return cornersOf(shapes).some((corner) => corner.clone().applyMatrix4(pose).distanceTo(corner.clone().applyMatrix4(matrix)) > least);
}

test("every joke does its trick on its own board: not into a board, not into what stands beside it, and not before its own tag", { timeout: 240_000 }, async () => {
  const world = await opening, [wrong, still]: [string[], string[]] = [[], []];
  const caught = new Set<string>();
  let count = 0;
  for (const id of RIDES) {
    world.startAgain({});
    const ride = await world.ride(id);
    for (const record of ride.tunnel.halls.flatMap(({ records }) => records)) {
      if (!record.data.thing || !isJokeThing(record.data.thing) || !record.thing) continue;
      count++;
      const trick = trickUnderBoard(record.matrix, trickOf(record.thing, { isQuiet: QUIET_RIDES.includes(id) }), ride.tunnel.shapesOf(record.thing));
      still.push(...(["doesNothing", "hops"].includes(trick.kind) || HALF_TIMES.some((share) => isFarFromHome(ride, record, trick, share, QUIET_RIDES.includes(id) ? SEEN / 2 : SEEN)) ? [] : [`${record.data.thing} ${id}`]));
      wrong.push(...wrongWith(ride, record, trick));
      // And what goes wrong on purpose is found.
      if (count <= 15) for (const [name, by] of Object.entries(FAULTS)) if (wrongWith(ride, record, { ...trick, at: (share) => ({ ...trick.at(share), ...by }) }).length > 0) caught.add(name);
    }
    ride.dispose();
  }
  expect({ count: count > 150, caught: [...caught].sort(), wrong, still: [...new Set(still)] }).toEqual({ count: true, caught: Object.keys(FAULTS).sort(), wrong: [], still: [] });
});
