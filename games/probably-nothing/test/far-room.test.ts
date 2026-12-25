// The floor of the child's room lies under all of the railway, whichever way the line goes.
import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { FarRoom } from "../src/collapse/smash/far-room.ts";
import { line } from "../src/world/line.ts";

afterEach(() => line.off());

test.each([["level and round a bend", 90, 0], ["uphill", 0, 6], ["downhill and round a bend", -60, -6]])("%s, no part of the floor comes over the rails", (_, turn, climb) => {
  line.lay([{ halls: 40, turn, climb }]);
  const z = -90;
  const room = new FarRoom();
  room.placeAt(z, 0);
  room.object.updateMatrixWorld();
  const points = room.object.geometry.getAttribute("position");
  // The floor is the first thing in it: a square of two triangles.
  const floor = Array.from({ length: 6 }, (_, i) => new THREE.Vector3().fromBufferAttribute(points, i).applyMatrix4(room.object.matrixWorld).y);
  const rails = Array.from({ length: 30 }, (_, i) => line.at(z + 10 - i * 2).position.y);
  expect({ isBent: room.object.userData["unbent"] !== true, isLevel: Math.max(...floor) - Math.min(...floor) < 1e-6, isUnderRails: Math.max(...floor) < Math.min(...rails) }).toEqual({ isBent: false, isLevel: true, isUnderRails: true });
});
