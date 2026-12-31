// The wagon stops where a scene can be seen: neither its desk nor GM-9 is before much of it. test/whole/looks-stops.check.ts asks a real picture the same, and has the same limit.
import * as THREE from "three";
import { expect, test } from "vitest";
import { sightHalls } from "../../src/ride/sights/index.ts";
import { stopsOf } from "../../src/ride/stops.ts";
import { RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { Picture } from "./eye.ts";
import { openWorld, SCREENS } from "./world.ts";

/** Pixels that the picture is high, and seconds in which a scene gets under way and a view that goes round to it gets there. */
const [HEIGHT, SETTLES] = [150, 1.4];
/** The share that a picture so small may be wrong by. */
const OFF = 0.009;
const opening = openWorld({ size: SCREENS.computer });
const isIn = (object: THREE.Object3D | null, roots: readonly THREE.Object3D[]): boolean => object !== null && (roots.includes(object) || isIn(object.parent, roots));

test("no more than a tenth of a scene is behind the wagon where it stops", { timeout: 300_000 }, async () => {
  const world = await opening;
  const hidden: string[] = [];
  for (const look of RIDES) {
    world.startAgain({ size: SCREENS.computer });
    const ride = await world.ride(look);
    const { cart, people, sights } = ride as unknown as { cart: { group: THREE.Group }; people: { group: THREE.Group }; sights: { group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[] };
    for (const { kind, hall, z } of stopsOf(look)) {
      if (kind !== "scene" || !sightHalls(look).includes(hall)) continue;
      ride.skipTo(-z / HALL_LENGTH);
      await world.step(ride, SETTLES);
      const scene = [...sights.filter((sight) => sight.pointIn(hall)).map(({ group }) => group), people.group];
      const drawn = () => new Picture(ride.scene, world.services.gfx.camera as THREE.PerspectiveCamera, { height: HEIGHT });
      const whole = drawn();
      cart.group.visible = false;
      const without = drawn();
      cart.group.visible = true;
      let [all, behind] = [0, 0];
      for (let x = 0.5; x < whole.width; x++) for (let y = 0.5; y < whole.height; y++) {
        if (!isIn(without.at(x, y)?.mesh ?? null, scene)) continue;
        all++;
        if (isIn(whole.at(x, y)?.mesh ?? null, [cart.group])) behind++;
      }
      if (behind > all * (LOOK_LIMITS.behindWagon.mouse + OFF)) hidden.push(`${look} ${hall}: ${((behind / all) * 100).toFixed(1)}%`);
    }
    ride.dispose();
  }
  expect(hidden).toEqual([]);
});
