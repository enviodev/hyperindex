import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { tipping, wheelFor } from "../src/play/damage.ts";
import { gravityAt, Physics, type Surroundings } from "../src/play/physics.ts";
import { line } from "../src/world/line.ts";
import { handlesAt } from "../src/world/wagon.ts";
import { Workbench } from "../src/world/workshop.ts";

const toy = (x: number, y: number, z: number) => {
  const object = new THREE.Object3D();
  object.userData["box"] = new THREE.Box3(new THREE.Vector3(-0.2, 0, -0.2), new THREE.Vector3(0.2, 0.4, 0.2));
  object.position.set(x, y, z);
  return object;
};
const run = (physics: Physics, seconds: number, wagonZ: (time: number) => number) => {
  for (let i = 1; i <= seconds * 60; i++) physics.update(1 / 60, wagonZ(i / 60));
};
afterEach(() => line.off());

test("a dropped toy comes to rest on the floor", () => {
  const physics = new Physics({ floorY: 0.1, halfWidth: 2.5, limit: 24 });
  const object = toy(1.5, 1.4, -6);
  physics.add(object, "box", 0.3);
  run(physics, 3, () => 0);
  expect(object.position.toArray().map((value) => Number(value.toFixed(1)))).toEqual([1.5, 0.1, -6]);
});

test("the wagon pushes a toy off the track, and one that is 20 m behind is let go", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
  const [pushed, passed] = [toy(0.2, 0, -6), toy(1.6, 0, 1)];
  const loose = [physics.add(pushed, "box", 0.3), physics.add(passed, "box", 0.3)];
  run(physics, 4, (time) => -6 * time);
  expect({ isBesideTheTrack: Math.abs(pushed.position.x) > 0.8, held: loose.map((one) => physics.has(one)), passed: passed.visible }).toEqual({ isBesideTheTrack: true, held: [true, false], passed: false });
});

test("a thrown toy glides on every screen: no frame stands still, and none jumps", () => {
  const speeds = [60, 90, 120, 144].map((frames) => {
    const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
    const object = toy(1.5, 1.4, -6);
    // It tumbles about where it is measured.
    object.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(0.4, 0.4, 0.4));
    physics.add(object, "box", 0.3, new THREE.Vector3(0, 0, -3));
    const seen = Array.from({ length: frames / 5 }, () => {
      const before = object.position.z;
      physics.update(1 / frames, 0);
      return (before - object.position.z) * frames;
    }).slice(3);
    return [frames, ...[Math.min(...seen), Math.max(...seen)].map((speed) => Number(speed.toFixed(1)))];
  });
  expect(speeds).toEqual([60, 90, 120, 144].map((frames) => [frames, 2.9, 3]));
});

test("only as many bodies as it was given room for", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
  const loose = Array.from({ length: 14 }, (_, i) => physics.add(toy(1.5, 0, -2 - i), "ball", 0.2));
  expect(loose.map((one) => physics.has(one))).toEqual([false, false, ...Array.from({ length: 12 }, () => true)]);
});

test("where the line goes downhill, down is a little ahead", () => {
  line.lay([{ halls: 6, climb: -12, steady: true }], { banks: false });
  const { y, z } = gravityAt(-39);
  expect([Number((Math.atan2(-z, -y) * (180 / Math.PI)).toFixed(1)), Number(Math.hypot(y, z).toFixed(2))]).toEqual([8.7, 9.82]);
});

test("the wagon carries its mended wheel from ride to ride", () => {
  expect((["dao", "defi", "jpegs", "weekend", "letters", "locks"] as const).map(wheelFor)).toEqual(["fine", "fine", "bun", "bun", "perfect", "perfect"]);
});

test("a wagon that loses a wheel goes over at once, and bounces once", () => {
  expect([0, 0.175, 0.35, 0.47, 0.6, 3].map((seconds) => Number(tipping(seconds).toFixed(2)))).toEqual([0, 0.25, 1, 0.82, 1, 1]);
});

test("on an upright phone the whistle is in the picture at a stop, wherever the finger is", () => {
  const eye = new THREE.PerspectiveCamera(78, 390 / 844, 0.03, 900);
  eye.position.set(0, 1.72, 0.55);
  const furthest = [-1, 0, 1].flatMap((aim) => {
    eye.rotation.set(-0.09, -aim * 0.42 * 0.12, 0, "YXZ");
    eye.updateMatrixWorld();
    return Math.abs(new THREE.Vector3(...handlesAt(true).whistle).project(eye).x);
  });
  expect(furthest.filter((x) => x > 0.95)).toEqual([]);
});

const throwAt = (surroundings: Partial<Surroundings>) => {
  const physics = new Physics({ floorY: 0, halfWidth: 3, limit: 12 }, { solidsNear: () => [], scenes: () => [], ducks: () => [], onDuck: () => {}, aboard: () => [], ...surroundings });
  const object = toy(1, 1, -6);
  object.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(0.2, 0.2, 0.2));
  physics.add(object, "ball", 0.2, new THREE.Vector3(6, 2, 0));
  let furthest = 0;
  for (let i = 0; i < 90; i++) {
    physics.update(1 / 60, 0);
    furthest = Math.max(furthest, object.position.x);
  }
  return Math.round(furthest * 10) / 10;
};
test("a thrown toy bounces off a shelf, off a duck, which hears of it once, and off whatever else a scene is made of", () => {
  let [knocks, squeaks] = [0, 0];
  const at = new THREE.Vector3(2, 1.2, -6);
  const shelf = throwAt({ solidsNear: () => [{ half: new THREE.Vector3(0.1, 1, 1), at, turn: new THREE.Quaternion(), onKnock: () => void knocks++ }] });
  const duck = throwAt({ ducks: () => [{ id: 7, key: "she", root: new THREE.Matrix4().setPosition(at), balls: [{ at: new THREE.Vector3(), radius: 0.5 }] }], onDuck: (id, _at, { x }) => void (squeaks += Number(id === 7 && x > 5)) });
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.2, 2, 2), new THREE.MeshStandardMaterial());
  wall.position.copy(at);
  const scene = throwAt({ scenes: () => [new THREE.Group().add(wall)] });
  expect({ nothing: throwAt({}), shelf, duck, scene, knocks, squeaks }).toEqual({ nothing: 2.9, shelf: 1.8, duck: 1.4, scene: 1.8, knocks: 1, squeaks: 1 });
});

/** A table in a scene, and a ball that has been dropped on it. `moves` says where the table is at a second. */
const onTable = (moves: (table: THREE.Object3D, second: number) => void, seconds: number) => {
  const table = new Workbench("table").add("gold", new THREE.BoxGeometry(1, 0.2, 1), "#ffffff").glue();
  return table.then((thing) => {
    thing.position.set(2, 1, -6);
    const physics = new Physics({ floorY: 0, halfWidth: 6, limit: 12 }, { solidsNear: () => [], scenes: () => [scene], ducks: () => [], onDuck: () => {}, aboard: () => [] });
    const scene = new THREE.Group().add(thing);
    const heard = new Set<string>();
    physics.onImpact = (_, speed, { is, madeOf }) => void (speed > 1 && heard.add(`${is} ${madeOf}`));
    const ball = toy(2, 1.4, -6);
    physics.add(ball, "ball", 0.2);
    for (let i = 0; i < seconds * 60; i++) {
      moves(thing, i / 60);
      physics.update(1 / 60, 40);
    }
    return { goes: Math.round(thing.position.x - 2), isOnIt: Math.abs(ball.position.x - thing.position.x) < 0.5 && Math.abs(ball.position.y - 1.1) < 0.01, isOnTheFloor: ball.position.y < 0.01, heard: [...heard] };
  });
};
test("what lies on a thing of a scene lies there, goes along with it, and falls once it is gone, and whoever hears it land is told on what", async () => {
  const [still, along, gone] = await Promise.all([onTable(() => {}, 6), onTable((table, second) => table.position.setX(2 + Math.max(0, Math.min(1, second - 2))), 8), onTable((table, second) => (table.visible = second < 6), 9)]);
  const lies = { goes: 0, isOnIt: true, isOnTheFloor: false, heard: ["thing brass"] };
  expect({ still, along, gone }).toEqual({ still: lies, along: { ...lies, goes: 1 }, gone: { goes: 0, isOnIt: false, isOnTheFloor: true, heard: ["thing brass", "floor null"] } });
});
