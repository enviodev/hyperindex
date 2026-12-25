import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { tipping, wheelFor } from "../src/play/damage.ts";
import { spotsFor } from "../src/play/loose.ts";
import { gravityAt, Physics } from "../src/play/physics.ts";
import { line } from "../src/world/line.ts";
import { handlesAt } from "../src/world/wagon.ts";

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

test("the wagon pushes a toy off the track, and one that is 6 m behind is let go", () => {
  const physics = new Physics({ floorY: 0, halfWidth: 2.5, limit: 12 });
  const [pushed, passed] = [toy(0.2, 0, -6), toy(1.6, 0, 1)];
  const loose = [physics.add(pushed, "box", 0.3), physics.add(passed, "box", 0.3)];
  run(physics, 1.2, (time) => -6 * time);
  expect({ aheadOfTheWagon: pushed.position.z < -7.2 - 1.9, held: loose.map((one) => physics.has(one)), passed: passed.visible }).toEqual({ aheadOfTheWagon: true, held: [true, false], passed: false });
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

test("toys lie beside the track, never in a claimed hall, and no toy is wanted twice in sight", () => {
  const spots = spotsFor(Array.from({ length: 60 }, (_, i) => `0x${i}`), (hall) => hall < 10 || hall > 12);
  const farApart = spots.every(({ toy, hall }, i) => spots.slice(i + 1).every((other) => other.toy !== toy || other.hall - hall > 5));
  expect({ halls: new Set(spots.map(({ hall }) => hall)).size > 30, claimed: spots.filter(({ hall }) => hall >= 10 && hall <= 12), offTrack: spots.every(({ x }) => Math.abs(x) > 0.9), farApart }).toEqual({ halls: true, claimed: [], offTrack: true, farApart: true });
});

test("on an upright phone the lever, the brake and the whistle are in the picture at a stop, wherever the finger is", () => {
  const eye = new THREE.PerspectiveCamera(78, 390 / 844, 0.03, 900);
  eye.position.set(0, 1.72, 0.55);
  const furthest = [-1, 0, 1].flatMap((aim) => {
    eye.rotation.set(-0.09, -aim * 0.42 * 0.12, 0, "YXZ");
    eye.updateMatrixWorld();
    return Object.values(handlesAt(true)).map(([x, y, z]) => Math.abs(new THREE.Vector3(x, y, z).project(eye).x));
  });
  expect(furthest.filter((x) => x > 0.95)).toEqual([]);
});
