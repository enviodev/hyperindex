// A tap on a toy sends it to a duck: whoever is hit gives, and from further off she falls over, where there is room for that.
import * as THREE from "three";
import { expect, test } from "vitest";
import { TIPS_FROM } from "../../src/life/tumble.ts";
import { QUIET_RIDES } from "../../src/ride/looks-of-rides.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { openWorld } from "./world.ts";

/** What the test has to get at, and the game keeps to itself. */
interface Inside {
  hall: number;
  group: THREE.Group;
}
/** Metres before the middle of a scene that a toy lies at, and that the wagon is behind it. */
const [BEFORE, BEHIND] = [3.4, 2];
/** The share of those with room to fall that do for a tap. Less, and hardly anybody would ever see it. */
const FALL = 0.7;
test("a toy that is tapped makes every duck give that it hits, and at least seven in ten of those fall who have room for it", { timeout: 300_000 }, async () => {
  const world = await openWorld();
  const [hit, unmoved]: [{ hasRoom: boolean; falls: boolean }[], string[]] = [[], []];
  for (const look of (RIDES as readonly RideId[]).filter((ride) => !QUIET_RIDES.includes(ride))) {
    const ride = await world.ride(look);
    const [toy] = ride.looseToys.toys;
    const { grip } = toy!;
    ride.brakes.set("somebody", 0);
    for (const sight of ride.sights) for (const side of [-1, 1]) {
      const { hall, group: { position: { z } } } = sight as unknown as Inside;
      if (z + BEFORE + BEHIND > 0) continue;
      ride.z = z + BEFORE + BEHIND;
      await world.step(ride, 0.5);
      if (toy!.loose) ride.physics.remove(toy!.loose);
      [toy!.loose, toy!.taps] = [null, 0];
      toy!.object.position.set(side * 1.1, 0, z + BEFORE);
      const { touch } = ride.ducks;
      let first: { key: string; hasRoom: boolean } | null = null;
      ride.ducks.touch = (i, by) => {
        const { key, isBusy } = ride.people.drawn[i]!;
        // Whoever a scene is about never falls, whatever room there is.
        first ??= { key, hasRoom: !isBusy && by!.room.free.length > 0 };
        touch.call(ride.ducks, i, by);
      };
      let [leans, squashed] = [0, 0];
      if (grip.verb === "carry") grip.onDrop(null, new THREE.Vector3());
      await world.step(ride, 1.6, () => {
        if (!first) return;
        const { topple, toppleAside, stretch } = ride.people.layer.of(first.key);
        leans = Math.max(leans, Math.hypot(topple, toppleAside));
        squashed = Math.min(squashed, stretch);
      });
      ride.ducks.touch = touch;
      if (!first) continue;
      const { key, hasRoom } = first as { key: string; hasRoom: boolean };
      hit.push({ hasRoom, falls: leans > TIPS_FROM });
      if (squashed > -0.05 && leans < 0.05) unmoved.push(`${look} ${hall}, ${key}`);
    }
    ride.dispose();
  }
  const withRoom = hit.filter(({ hasRoom }) => hasRoom);
  const share = withRoom.filter(({ falls }) => falls).length / withRoom.length;
  expect({ areMany: hit.length > 40 && withRoom.length > 15, unmoved, falls: share >= FALL || share, withoutRoom: hit.filter(({ hasRoom, falls }) => falls && !hasRoom).length }).toEqual({ areMany: true, unmoved: [], falls: true, withoutRoom: 0 });
});
