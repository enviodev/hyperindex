// Every joke on the shelves, from the seat of the wagon: whether it can be read on the way past, or something stands before it.
import * as THREE from "three";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Ride } from "../../src/ride/ride.ts";
import { HIDDEN_GEMS, ODD_TAGS } from "../../src/story/hidden-gems.ts";
import { RIDES } from "../../src/together/rides.ts";
import { TAG, tagBefore } from "../../src/world/hall-plan.ts";
import { line } from "../../src/world/line.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { nameOf, Picture } from "./eye.ts";
import { openWorld, type World } from "./world.ts";

/** Metres above the track, and before a tag: from where it is large enough to be read until it leaves the picture of a phone. */
const EYES = 1.62;
const [NEAREST, FURTHEST, STEP] = [2, 7.5, 0.5];
/** Along the words, from their middle: with four of these five free, nobody has to guess. */
const ALONG = [-0.4, -0.2, 0, 0.2, 0.4];
const ENOUGH = 4;
/** Metres in which it can be read: a second, at the 3 m/s that nothing is faster than. */
const LEAST = 3;

/** Over how many metres of the way a tag is free, and what hides it on the rest of it. */
function inSight({ scene, tunnel }: { scene: THREE.Scene; tunnel: Pick<Ride["tunnel"], "update"> }, record: Pick<ThingRecord, "tag">): { metres: number; behind: string[] } {
  const middle = new THREE.Vector3().setFromMatrixPosition(record.tag);
  const camera = new THREE.PerspectiveCamera(12, 1.6, 0.03, 60);
  const behind = new Set<string>();
  let metres = 0;
  for (let before = NEAREST; before <= FURTHEST; before += STEP) {
    tunnel.update(0, middle.z + before);
    line.toWorld(new THREE.Vector3(0, EYES, middle.z + before), camera.position);
    camera.lookAt(line.toWorld(middle));
    camera.updateMatrixWorld();
    const picture = new Picture(scene, camera, { height: 60 });
    const places = ALONG.map((share) => new THREE.Vector3(share * TAG.width, 0, 0).applyMatrix4(record.tag));
    const hidden = places.filter((place) => !picture.sees(place));
    if (places.length - hidden.length >= ENOUGH) metres += STEP;
    else for (const place of hidden) {
      const { x, y } = picture.spotOf(place)!;
      behind.add(nameOf(picture.at(x, y)!.mesh));
    }
  }
  return { metres, behind: [...behind] };
}

test("a board before a tag is noticed when it hides too much of the way, and only then", () => {
  const { tag } = tagBefore(2.5, 1, 1.2, 0, 0);
  const metresBehind = (edge: number) => {
    const board = new THREE.Mesh(new THREE.BoxGeometry(3, 3, 0.02), new THREE.MeshStandardMaterial());
    board.position.set(edge + 1.5, 1.5, 1);
    const scene = new THREE.Scene().add(board);
    scene.updateMatrixWorld();
    return inSight({ scene, tunnel: { update() {} } }, { tag }).metres;
  };
  // All of it, a sixth more than it may, and a sixth less.
  expect([0.5, 1.85, 1.95].map(metresBehind)).toEqual([0, 2.5, 3.5]);
});

let world: World;
beforeAll(async () => {
  world = await openWorld();
});
const measured: string[] = [];
afterAll(() => console.log(measured.join("\n")));

test.each(RIDES)("every written tag on %s is there, and can be read for a second on the way past", async (id) => {
  const ride = await world.ride(id);
  const tags = ride.tunnel.halls.flatMap(({ records }) => records.filter(({ data }) => data.tag));
  const seen = tags.map((record) => ({ title: record.data.tag!.title, hall: record.hall, bay: `${record.bay.side} ${record.bay.bay}`, ...inSight(ride, record) }));
  measured.push(...seen.filter(({ metres }) => metres < 5).map(({ title, hall, bay, metres, behind }) => `${id} ${hall} ${bay} ${title}: ${metres} ${behind.join()}`));
  ride.dispose();
  // An envelope or a job may want the shelves of a hall for itself.
  const hung = new Set(seen.map(({ title }) => title));
  expect({
    hidden: seen.filter(({ metres }) => metres < LEAST),
    leftOut: [...HIDDEN_GEMS[id], ODD_TAGS[id]].filter(({ title }) => !hung.has(title)).map(({ title }) => title),
  }).toEqual({ hidden: [], leftOut: [] });
});
