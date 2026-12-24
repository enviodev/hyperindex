import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { LINES } from "../src/ride/lines.ts";
import { line } from "../src/world/line.ts";

afterEach(() => line.off());

test("a place on every line comes back from the world where it was", () => {
  const point = new THREE.Vector3(1.8, 2.4, 0);
  const strays = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    return Array.from({ length: 500 }, (_, i) => {
      point.z = 3 - i;
      return line.toLine(line.toWorld(point), point.z + 4).distanceTo(point);
    })
      .filter((distance) => distance > 0.01)
      .map((distance) => `${chapter}: ${distance}`);
  });
  expect(strays).toEqual([]);
});

test("no line turns or climbs enough to make anybody ill, or breaks", () => {
  const speed = 6.4;
  const ill = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    const problems: string[] = [];
    for (let z = 0; z > -stretches.reduce((sum, { halls }) => sum + halls, 0) * 13; z--) {
      const here = line.at(z);
      const ahead = line.at(z - 1);
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(here.turn);
      const pitch = THREE.MathUtils.radToDeg(Math.asin(forward.y));
      const turn = THREE.MathUtils.radToDeg(here.turn.angleTo(ahead.turn)) * speed;
      const step = here.position.distanceTo(ahead.position);
      if (Math.abs(pitch) > 14 || turn > 22 || Math.abs(step - 1) > 0.04) problems.push(`${chapter} at ${-z} m: pitch ${pitch.toFixed(1)}, turn ${turn.toFixed(1)}/s, step ${step.toFixed(3)}`);
    }
    return problems;
  });
  expect(ill).toEqual([]);
});
