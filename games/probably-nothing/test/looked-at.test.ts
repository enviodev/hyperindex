// What counts as looking straight at a thing.
import * as THREE from "three";
import { expect, test } from "vitest";
import { looksStraightAt } from "../src/ride/looked-at.ts";
import { CRUISE } from "../src/world/pace.ts";

const eye = new THREE.Vector3(0, 1.6, 0);
const toward = (degrees: number) => new THREE.Vector3(Math.sin((degrees * Math.PI) / 180), 0, -Math.cos((degrees * Math.PI) / 180));
const at = (distance: number, degrees = 0) => eye.clone().addScaledVector(toward(degrees), distance);

test("it is near enough, in front of the lamp and near the middle of the picture, and a phone shows less to a side", () => {
  const looks = (thing: THREE.Vector3, lamp: number, middle: number, isNarrow = false) => looksStraightAt({ eye, lamp: toward(lamp), middle: toward(middle), isNarrow }, thing, 0.5);
  expect({
    straight: looks(at(6), 0, 0),
    tooFar: looks(at(13), 0, 0),
    tooNear: looks(at(1.5), 0, 0),
    lampBeside: looks(at(6), 9, 0),
    besideThePicture: looks(at(6), 0, 24),
    lampOnlyWide: looks(at(6), 0, 20),
    lampOnlyNarrow: looks(at(6), 0, 20, true),
  }).toEqual({ straight: true, tooFar: false, tooNear: false, lampBeside: false, besideThePicture: false, lampOnlyWide: true, lampOnlyNarrow: false });
});

test("whoever only looks ahead at a thing beside the line never gets half a second of it", () => {
  const view = { eye, lamp: toward(0), middle: toward(0), isNarrow: false };
  const seconds = [CRUISE, 2 * CRUISE].map((speed) => {
    let seen = 0;
    for (let ahead = 14; ahead > -1; ahead -= speed / 60) if (looksStraightAt(view, new THREE.Vector3(1.75, 1.4, -ahead))) seen += 1 / 60;
    return seen < 0.5;
  });
  expect(seconds).toEqual([true, true]);
});

test("whoever turns to a scene has looked for half a second before it is 9 m away", () => {
  let [seen, saidAt] = [0, 0];
  for (let ahead = 14; ahead > 2 && !saidAt; ahead -= 2.9 / 60) {
    const thing = new THREE.Vector3(1.75, 1.4, -ahead);
    const to = thing.clone().sub(eye).normalize();
    seen += looksStraightAt({ eye, lamp: to, middle: to.clone().lerp(toward(0), 0.5).normalize(), isNarrow: true }, thing) ? 1 / 60 : 0;
    if (seen >= 0.5) saidAt = ahead;
  }
  expect(saidAt > 9).toBe(true);
});
