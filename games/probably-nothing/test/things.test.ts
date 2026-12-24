import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { tipping, wagonFor } from "../src/play/damage.ts";
import { spotsFor } from "../src/play/loose.ts";
import { boards, isEnough, readings, stampsOf, yamsForNext } from "../src/play/machines.ts";
import { gravityAt, Physics } from "../src/play/physics.ts";
import { line } from "../src/world/line.ts";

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

test("the wagon carries its mends from ride to ride", () => {
  expect((["dao", "kitties", "jpegs", "letters", "locks"] as const).map(wagonFor)).toEqual([
    { wheel: "fine", bumper: "fine" },
    { wheel: "fine", bumper: "croissant" },
    { wheel: "bun", bumper: "croissant" },
    { wheel: "perfect", bumper: "croissant" },
    { wheel: "perfect", bumper: "croissant" },
  ]);
});

test("a wagon that loses a wheel goes over at once, and bounces once", () => {
  expect([0, 0.175, 0.35, 0.47, 0.6, 3].map((seconds) => Number(tipping(seconds).toFixed(2)))).toEqual([0, 0.25, 1, 0.82, 1, 1]);
});

test("each lemon costs more yams than the last", () => {
  expect([6, 5, 4].map(yamsForNext)).toEqual([1, 2, 3]);
});

test("whoever pays most gets a step, and of two who pay the same the one who was there first", () => {
  expect(boards([3, 5, 1, 4, 2, 5, 4, 2], 6)).toEqual([1, 5, 3, 6, 0, 4]);
});

test("another button lifts the crowd's mark as far as the needle, and only waiting closes the gap", () => {
  const states = [{ buttons: 0, left: 3 }, { buttons: 2, left: 0 }, { buttons: 4, left: 2 }, { buttons: 2, left: 3 }];
  expect(states.map((state) => ({ ...readings(state), isEnough: isEnough(state) }))).toEqual([
    { mark: 5141, needle: 5141, sitting: 3, isEnough: false },
    { mark: 10283, needle: 7198, sitting: 10, isEnough: false },
    { mark: 10283, needle: 9254, sitting: 12, isEnough: false },
    { mark: 7198, needle: 7198, sitting: 7, isEnough: true },
  ]);
});

test("a block's picture is another one than its neighbours', in the colour of its real hash", () => {
  expect(stampsOf(["0x00ab", "0x3cfe", "0x4e11", "0x55aa", "0xa2bb", "0x7700"])).toEqual([
    { picture: "boot", color: "red" }, { picture: "star", color: "red" }, { picture: "fish", color: "green" }, { picture: "moon", color: "blue" }, { picture: "key", color: "green" }, { picture: "boot", color: "orange" },
  ]);
});

test("toys lie beside the track, never in a claimed hall, and no toy is wanted twice in sight", () => {
  const spots = spotsFor(Array.from({ length: 60 }, (_, i) => `0x${i}`), (hall) => hall < 10 || hall > 12);
  const farApart = spots.every(({ toy, hall }, i) => spots.slice(i + 1).every((other) => other.toy !== toy || other.hall - hall > 5));
  expect({ halls: new Set(spots.map(({ hall }) => hall)).size > 30, claimed: spots.filter(({ hall }) => hall >= 10 && hall <= 12), offTrack: spots.every(({ x }) => Math.abs(x) > 0.9), farApart }).toEqual({ halls: true, claimed: [], offTrack: true, farApart: true });
});
