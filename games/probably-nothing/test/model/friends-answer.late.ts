import * as THREE from "three";
import { expect, test } from "vitest";
import { FRIENDS } from "../../src/ride/den-people.ts";
import { line } from "../../src/world/line.ts";
import { recordRide } from "./recording.ts";
import { openWorld } from "./world.ts";

/** Seconds in which somebody notices who has answered. */
const SEEN_FOR = 1;

test("whoever asks whether anybody came sees somebody answer, on an upright picture as well", async () => {
  const world = await openWorld(), seconds = FRIENDS.map(() => 0);
  let last = 0;
  await recordRide(world, {
    ride: "morning", player: "does it", screen: "phone",
    each: ({ ride, second }) => {
      const { beat } = ride.ending as unknown as { beat?: string };
      if (beat === "answered" || beat === "friend") for (const [i, { at: [x, y, z] }] of FRIENDS.entries()) {
        const at = line.toWorld(new THREE.Vector3(x, y + 0.5, ride.tunnel.endZ + z)).project(world.services.gfx.camera);
        if (at.z < 1 && Math.abs(at.x) < 1 && Math.abs(at.y) < 1) seconds[i]! += second - last;
      }
      last = second;
    },
  });
  expect(seconds.filter((seen) => seen >= SEEN_FOR).length).toBeGreaterThan(0);
});
