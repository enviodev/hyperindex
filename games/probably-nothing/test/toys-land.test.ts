// Whatever is thrown at a scene lies where it has landed.
import type * as CANNON from "cannon-es";
import * as THREE from "three";
import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import { Physics, type Surroundings } from "../src/play/physics.ts";
import { ducksNear, surroundingsOf } from "../src/ride/surroundings.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { eachScene } from "./every-scene.ts";
import { openWorld } from "./model/world.ts";
import { nameOf, scenesIn, type Shown } from "./scenes-at-moments.ts";
import { depthAt, firstHit } from "./solid.ts";

const DT = 1 / 60;
const RADIUS = 0.12;
/** Metres: from how high it is dropped, and the sides of a face that counts. */
const [DROPS, FACE, APART] = [0.5, 0.3, 0.1];
/** Radians that a face may slope and still be level, and the metres that it may be uneven. */
const LEVEL = { slopes: 0.1, uneven: 0.006 };
const LOW = 0.05;

/** The middle of every level face that a ball can be dropped on, each of them far enough from the next. */
function levelFaces(scene: Shown): THREE.Vector3[] {
  const solids = [...scene.parts(), ...scene.ducks(), ...scene.wings()];
  const box = solids.reduce((all, one) => all.union(one.box), new THREE.Box3());
  const [across, along] = [Math.ceil((box.max.x - box.min.x) / APART) + 1, Math.ceil((box.max.z - box.min.z) / APART) + 1];
  const down = new THREE.Vector3(0, -1, 0);
  const heights = new Map<string, number[]>();
  for (let i = 0; i < across; i++) for (let j = 0; j < along; j++) {
    const from = new THREE.Vector3(box.min.x + i * APART, box.max.y + 1, box.min.z + j * APART);
    const found: number[] = [];
    for (;;) {
      const way = firstHit(solids, from, down);
      if (from.y - way < LOW) break;
      from.y -= way;
      if (way > DROPS + RADIUS && solids.every((solid) => depthAt(solid, from.clone().setY(from.y + LOW)) === 0)) found.push(from.y);
      from.y -= 0.002;
    }
    heights.set(`${i} ${j}`, found);
  }
  const many = Math.round(FACE / APART);
  const faces: THREE.Vector3[] = [];
  const steps = Array.from({ length: (many + 1) ** 2 }, (_, i) => [i % (many + 1), Math.floor(i / (many + 1))] as const);
  for (let i = 0; i + many < across; i++) for (let j = 0; j + many < along; j++)
    for (const y of heights.get(`${i} ${j}`)!) {
      const ys = steps.map(([di, dj]) => (heights.get(`${i + di} ${j + dj}`) ?? []).reduce((best, other) => (Math.abs(other - y) < Math.abs(best - y) ? other : best), Infinity));
      const [slopeX, slopeZ] = [(ys[many]! - ys[0]!) / FACE, (ys[many * (many + 1)]! - ys[0]!) / FACE];
      if (!(Math.hypot(slopeX, slopeZ) <= LEVEL.slopes) || steps.some(([di, dj], nth) => !(Math.abs(ys[nth]! - y - (di * slopeX + dj * slopeZ) * APART) <= LEVEL.uneven))) continue;
      const middle = new THREE.Vector3(box.min.x + (i + many / 2) * APART, y + ((slopeX + slopeZ) * FACE) / 2, box.min.z + (j + many / 2) * APART);
      if (faces.every((face) => face.distanceTo(middle) >= FACE)) faces.push(middle);
    }
  return faces;
}
const ballAt = (at: THREE.Vector3): THREE.Object3D => {
  const ball = new THREE.Object3D();
  ball.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3().setScalar(RADIUS * 2));
  ball.position.copy(at);
  return ball;
};
const aroundOf = ({ group, people }: Shown): Surroundings => ({ solidsNear: () => [], scenes: () => [group], ducks: () => ducksNear({ people, z: group.position.z }), onDuck: () => {}, aboard: () => [] });
/** The wagon is far away. */
const AWAY = 60;

test("a ball that is dropped on anything level in any scene lies still on it, and never sinks into it", { timeout: 110_000 }, async () => {
  const drops: { says: string; lies: boolean; isOn: boolean; sinks: number }[] = [];
  await eachScene((scene) => {
    scene.goTo(scene.still);
    for (const face of levelFaces(scene)) {
      const physics = new Physics({ floorY: 0, halfWidth: 6, limit: 12 }, aroundOf(scene));
      const { body } = physics.add(ballAt(face.clone().setY(face.y + DROPS)), "ball", 0.25);
      let sinks = 0;
      for (let time = 0; time < 4; time += DT) {
        physics.update(DT, AWAY);
        const { x, y, z } = body.position;
        if (Math.hypot(x - face.x, z - face.z) < FACE / 3) sinks = Math.max(sinks, face.y + RADIUS - y);
      }
      const { x, y, z } = body.position;
      drops.push({ says: `${nameOf(scene)}: from ${face.toArray().map((metres) => metres.toFixed(2))} to ${[x, y - RADIUS, z].map((metres) => metres.toFixed(2))}, sank ${sinks.toFixed(3)}, ${body.velocity.length().toFixed(2)} m/s`, lies: body.velocity.length() < 0.05, isOn: Math.abs(y - RADIUS - face.y) < 0.05, sinks });
    }
  });
  const share = (all: readonly unknown[]) => all.length / drops.length;
  if (process.env["TELL"]) await import("node:fs").then(({ writeFileSync }) => writeFileSync(process.env["TELL"]!, [share(drops.filter(({ lies }) => lies)), share(drops.filter(({ isOn }) => isOn)), ...drops.filter(({ lies, isOn, sinks }) => !lies || !isOn || sinks > 0.02).map(({ says }) => says)].join("\n")));
  expect({ many: drops.length > 60, lie: share(drops.filter(({ lies }) => lies)) >= 0.95, sink: drops.filter(({ sinks }) => sinks > 0.02).map(({ says }) => says) }).toEqual({ many: true, lie: true, sink: [] });
});

/** With twelve toys in the air before each scene. */
const MOST = { bodies: 90, boxes: 400, pairs: 300 };
test("there is never more to work out than that, with twelve toys among the things of each scene and its hall", { timeout: 110_000 }, async () => {
  const world = await openWorld();
  const most = { bodies: 0, boxes: 0, pairs: 0 };
  const too: string[] = [];
  const random = new Random(12);
  for (const look of RIDES as readonly RideId[]) {
    const ride = await world.ride(look);
    for (const scene of scenesIn(look, ride)) {
      const physics = new Physics({ floorY: 0, halfWidth: ride.tunnel.style.wall, limit: 24 }, surroundingsOf(ride));
      const { world: bodies } = physics as unknown as { world: CANNON.World };
      const { z } = scene.group.position;
      const found = { bodies: 0, boxes: 0, pairs: 0 };
      const { broadphase } = bodies;
      const { collisionPairs } = broadphase;
      broadphase.collisionPairs = (all, ones, others) => {
        collisionPairs.call(broadphase, all, ones, others);
        found.pairs = Math.max(found.pairs, ones.length);
      };
      for (let i = 0; i < 12; i++) physics.add(ballAt(new THREE.Vector3(scene.side * random.range(0.2, 0.9), random.range(1, 2), z + random.range(0.5, 2.5))), i % 2 ? "ball" : "box", 0.25, new THREE.Vector3(scene.side * random.range(1, 4), random.range(0, 2), -random.range(0, 4)));
      for (let i = 1; i <= 300; i++) {
        scene.goTo(i * DT);
        physics.update(DT, z + 5);
        found.bodies = Math.max(found.bodies, bodies.bodies.length);
        found.boxes = Math.max(found.boxes, bodies.bodies.reduce((sum, { shapes }) => sum + shapes.length, 0));
      }
      for (const what of ["bodies", "boxes", "pairs"] as const) {
        most[what] = Math.max(most[what], found[what]);
        if (found[what] > MOST[what]) too.push(`${nameOf(scene)}: ${found[what]} ${what}`);
      }
    }
    ride.dispose();
  }
  if (process.env["TELL"]) await import("node:fs").then(({ writeFileSync }) => writeFileSync(`${process.env["TELL"]!}.counts`, JSON.stringify([most, too], null, 1)));
  expect(too).toEqual([]);
});
