import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { LINES } from "../src/ride/lines.ts";
import { line } from "../src/world/line.ts";
import { CRUISE } from "../src/world/pace.ts";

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
  const ill = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    const problems: string[] = [];
    for (let z = 0; z > -stretches.reduce((sum, { halls }) => sum + halls, 0) * 13; z--) {
      const here = line.at(z);
      const ahead = line.at(z - 1);
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(here.turn);
      const pitch = THREE.MathUtils.radToDeg(Math.asin(forward.y));
      const turn = THREE.MathUtils.radToDeg(here.turn.angleTo(ahead.turn)) * CRUISE;
      const step = here.position.distanceTo(ahead.position);
      if (Math.abs(pitch) > 14 || turn > 10.3 || Math.abs(step - 1) > 0.04) problems.push(`${chapter} at ${-z} m: pitch ${pitch.toFixed(1)}, turn ${turn.toFixed(1)}/s, step ${step.toFixed(3)}`);
    }
    return problems;
  });
  expect(ill).toEqual([]);
});

/** Somewhere inside the walls, floor and ceiling. */
const isWall = ({ x, y }: THREE.Vector3) => Math.abs(x) > 2.7 || y < 0.1 || y > 3.7;

test("the lamp falls where the pointer is, on every bend", () => {
  const eye = new THREE.PerspectiveCamera(62, 16 / 9, 0.03, 900);
  const camera = eye.clone();
  const ray = new THREE.Raycaster();
  const astray = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    return Array.from({ length: 60 }, (_, i) => -i * 8.5).flatMap((z) =>
      [-0.8, -0.3, 0, 0.4, 0.8].flatMap((x) =>
        [-0.35, 0.05, 0.5].flatMap((y) => {
          eye.position.set(0, 1.72, z + 0.55);
          line.seeThrough(eye, camera);
          ray.setFromCamera(new THREE.Vector2(x, y), camera);
          const aimed = line.toWorld(line.march(ray.ray, z, 21, isWall));
          // The lamp stands beside the driver, so the two only meet if the place is right in depth as well.
          const lamp = line.toWorld(new THREE.Vector3(0.69, 1.92, z - 1.02));
          const beam = new THREE.Ray(lamp, aimed.clone().sub(lamp).normalize());
          const lit = line.toWorld(line.march(beam, z, lamp.distanceTo(aimed) + 1, isWall));
          const degrees = THREE.MathUtils.radToDeg(lit.sub(camera.position).angleTo(ray.ray.direction));
          return degrees > 1 ? [`${chapter} at ${-z} m, pointing at ${x}, ${y}: ${degrees.toFixed(2)} degrees`] : [];
        }),
      ),
    );
  });
  expect(astray).toEqual([]);
});
