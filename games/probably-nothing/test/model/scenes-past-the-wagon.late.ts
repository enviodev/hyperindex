// The wagon stops where a scene can be seen: neither its desk nor GM-9 is before much of it. test/whole/looks-stops.check.ts asks the same of the game in a browser, and has the same limit.
import type * as THREE from "three";
import { expect, test } from "vitest";
import { sightHalls } from "../../src/ride/sights/index.ts";
import { stopsOf } from "../../src/ride/stops.ts";
import { RIDES } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { behindWagon } from "../shared/behind-wagon.ts";
import { LOOK_LIMITS } from "../whole/look-limits.ts";
import { openWorld, SCREENS } from "./world.ts";

/** Seconds in which a scene gets under way and a view that goes round to it gets there. */
const SETTLES = 1.4;
const opening = openWorld({ size: SCREENS.computer });

test.each([["mouse", SCREENS.computer], ["touch", SCREENS.phone]] as const)("the wagon is not before much of a scene where it stops, by %s", { timeout: 300_000 }, async (hand, size) => {
  const world = await opening;
  const hidden: string[] = [];
  for (const look of RIDES) {
    world.startAgain({ size });
    const ride = await world.ride(look);
    for (const { kind, hall, z } of stopsOf(look)) {
      if (kind !== "scene" || !sightHalls(look).includes(hall)) continue;
      ride.skipTo(-z / HALL_LENGTH);
      // It would roll on in that time, and what is before a scene from there is another matter.
      ride.brakes.set("test", 0);
      await world.step(ride, SETTLES);
      ride.brakes.delete("test");
      const behind = behindWagon(ride, world.services.gfx.camera as THREE.PerspectiveCamera, hall);
      if (behind === null || behind > LOOK_LIMITS.behindWagon[hand]) hidden.push(`${look} ${hall}: ${behind === null ? "not there" : `${(behind * 100).toFixed(1)}%`}`);
    }
    ride.dispose();
  }
  expect(hidden).toEqual([]);
});
