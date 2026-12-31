// Whoever is in a scene beside the line stands in their own place, and has hold of what they carry.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NECK } from "../src/life/bodies.ts";
import { duckBody, HEAD } from "../src/life/ducks.ts";
import type { People, Person } from "../src/ride/rooms/people.ts";
import { loadPeople, loadSights, sightHalls } from "../src/ride/sights/index.ts";
import { Stage } from "../src/ride/sights/scene.ts";
import type { SightHost } from "../src/ride/sights/sight.ts";
import { RIDES } from "../src/together/rides.ts";
import { paperOnly } from "./paper-only.ts";

// The one shape that is fetched, for the duck.
vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));

/** Metres. Rubber gives a little, and the end of a wing is as wide as `reach`. */
const MOST = { into: 0.04, reach: 0.1 };
/** Longer than a scene takes to come round, looked at so often. */
const SECONDS = { all: 9, step: 0.25 };
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const box = new THREE.Box3().setFromBufferAttribute(duckBody().getAttribute("position") as THREE.BufferAttribute);
const BODY = { at: box.getCenter(new THREE.Vector3()), radii: box.getSize(new THREE.Vector3()).multiplyScalar(0.5) };
const HEAD_AT = new THREE.Vector3(0, NECK + HEAD.y, 0);
const ball = new THREE.SphereGeometry(1, 14, 10).getAttribute("position");
const skin = Array.from({ length: ball.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(ball, i)).flatMap((point) => [point.clone().multiply(BODY.radii).add(BODY.at), point.clone().multiplyScalar(HEAD.radius).add(HEAD_AT)]);
/** How many metres the skin of one duck goes into another. */
function goesInto(one: People["drawn"][number], other: People["drawn"][number]): number {
  const into = other.root.clone().invert().multiply(one.root);
  const at = new THREE.Vector3();
  const depths = skin.map((point) => {
    at.copy(point).applyMatrix4(into);
    const inHead = HEAD.radius - at.distanceTo(HEAD_AT);
    return Math.max(inHead, (1 - at.sub(BODY.at).divide(BODY.radii).length()) * Math.min(...BODY.radii.toArray()));
  });
  return Math.max(...depths) * other.size;
}
/** Metres from a place to the nearest surface of something. */
function farFrom(thing: THREE.Object3D, place: THREE.Vector3): number {
  let least = Infinity;
  const triangle = new THREE.Triangle();
  const nearest = new THREE.Vector3();
  thing.updateWorldMatrix(true, true);
  thing.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const shape = (node.geometry as THREE.BufferGeometry).toNonIndexed().getAttribute("position");
    const at = node.worldToLocal(place.clone());
    for (let i = 0; i < shape.count; i += 3) least = Math.min(least, triangle.setFromAttributeAndIndices(shape, i, i + 1, i + 2).closestPointToPoint(at, nearest).distanceTo(at) * node.matrixWorld.getMaxScaleOnAxis());
  });
  return least;
}

test.each([...RIDES, "morning"].filter((look) => sightHalls(look).length > 0))("beside the line of %s nobody stands inside of somebody else, and nothing hangs in the air next to a wing", async (look) => {
  const held: { thing: THREE.Object3D; person: Person; hand: 0 | 1 }[] = [];
  const hold = Stage.prototype.hold;
  vi.spyOn(Stage.prototype, "hold").mockImplementation(function (this: Stage, thing, person, hand, pose, off) {
    hold.call(this, thing, person, hand, pose, off);
    // Some only want to know where the hand is.
    if (thing.getObjectByProperty("isMesh", true)) held.push({ thing, person, hand });
  });
  const people = await loadPeople(look, "low");
  const ride = { people, scene: new THREE.Scene(), z: 0, hasHandsFull: false, glanceAt: null, speaksOf: null, tunnel: { falls: null }, hands: { add() {}, remove() {} }, services: { input: { held: new Set() }, audio: new Proxy({}, { get: () => () => {} }), talk: { busy: false }, gfx: { quality: "low", reducedMotion: false } } };
  const wrong = new Set<string>();
  for (const sight of await loadSights(look, ride as unknown as SightHost)) {
    const { group, stage } = sight as unknown as { group: THREE.Group; stage?: Stage };
    ride.z = group.position.z + 5;
    for (let time = 0; time < SECONDS.all; time += SECONDS.step) {
      held.length = 0;
      people.begin();
      sight.update(SECONDS.step);
      people.end();
      for (const [i, one] of people.drawn.entries()) for (const [j, other] of people.drawn.entries()) if (i !== j && goesInto(one, other) > MOST.into) wrong.add(`hall ${sight.hall}: ducks ${i} and ${j}`);
      // A hand may hold a thing by something that is put together with it, as a torch by its handle and not by its light.
      const reaches = new Map<string, number>();
      for (const { thing, person, hand } of held) {
        if (!thing.visible) continue;
        const wing = new THREE.Object3D();
        hold.call(stage!, wing, person, hand);
        group.updateWorldMatrix(true, false);
        const by = `hall ${sight.hall}: wing ${hand} of who stands at ${person.x.toFixed(1)}`;
        reaches.set(by, Math.min(reaches.get(by) ?? Infinity, farFrom(thing, group.localToWorld(wing.position.clone()))));
      }
      for (const [by, metres] of reaches) if (metres > MOST.reach) wrong.add(by);
    }
    sight.dispose();
  }
  vi.restoreAllMocks();
  expect([...wrong]).toEqual([]);
});
