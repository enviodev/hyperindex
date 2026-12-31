// The wagon stops where a scene can be seen: neither its desk nor GM-9 is before much of it. test/whole/looks-stops.check.ts asks a real picture the same, and has the same limit.
import * as THREE from "three";
import { expect, test } from "vitest";
import { sightHalls } from "../../src/ride/sights/index.ts";
import { stopsOf } from "../../src/ride/stops.ts";
import { RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { Picture } from "./eye.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

/** Pixels that the picture is high, and seconds in which a scene gets under way and a view that goes round to it gets there. */
const [HEIGHT, SETTLES] = [150, 1.4];
const opening = openWorld({ size: SCREENS.computer });
const isIn = (object: THREE.Object3D | null, roots: readonly THREE.Object3D[]): boolean => object !== null && (roots.includes(object) || isIn(object.parent, roots));

test.each([["mouse", SCREENS.computer], ["touch", SCREENS.phone]] as const)("the wagon is not before much of a scene where it stops, by %s", { timeout: 300_000 }, async (hand, size) => {
  const world = await opening;
  const hidden: string[] = [];
  for (const look of RIDES) {
    world.startAgain({ size });
    const ride = await world.ride(look);
    const { cart, people, sights } = ride as unknown as { cart: { group: THREE.Group }; people: { group: THREE.Group }; sights: { group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[] };
    for (const { kind, hall, z } of stopsOf(look)) {
      if (kind !== "scene" || !sightHalls(look).includes(hall)) continue;
      ride.skipTo(-z / HALL_LENGTH);
      // It would roll on in that time, and what is before a scene from there is another matter.
      for (let seconds = 0; seconds < SETTLES; seconds += PICTURE) {
        ride.z = z;
        await world.step(ride, PICTURE);
      }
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
      if (behind > all * LOOK_LIMITS.behindWagon[hand]) hidden.push(`${look} ${hall}: ${((behind / all) * 100).toFixed(1)}%`);
    }
    ride.dispose();
  }
  expect(hidden).toEqual([]);
});
