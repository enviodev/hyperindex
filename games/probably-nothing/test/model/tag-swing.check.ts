import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { hallLamps } from "../../src/world/hall-light.ts";
import { TAG } from "../../src/world/hall-plan.ts";
import { ACT, OUT } from "../../src/world/tag-swing.ts";
import { hasTwoFaces } from "../../src/world/tag-label.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { play } from "./play.ts";
import { openWorld, SCREENS, type World } from "./world.ts";

const opening = openWorld();
const CORNERS = [-1, 1].flatMap((x) => [-1, 1].map((y) => new THREE.Vector3((x * TAG.width) / 2, (y * TAG.height) / 2, 0)));

/** What the tags do on a piece of a ride, picture by picture. */
async function watched(world: World, reducedMotion: boolean) {
  world.startAgain({ size: { ...SCREENS.computer, isStill: reducedMotion } });
  const ride = await world.ride("head"), homes = new Map<ThingRecord, THREE.Matrix4>();
  for (const { records } of ride.tunnel.halls) for (const record of records) if (hasTwoFaces(record.data)) homes.set(record, record.tag.clone());
  const begun = new Map<ThingRecord, number>(), rests: number[] = [], sizes = new Set<number>();
  const { onPunchline } = ride.tagSwings;
  ride.tagSwings.onPunchline = (record) => {
    rests.push(world.second - begun.get(record)!);
    onPunchline!(record);
  };
  let nearest = Infinity, last: ThingRecord | null = null;
  await play(world, ride, "does it", { seconds: 90, each: () => {
    const { out } = ride.tagSwings;
    if (out && out !== last) begun.set(out, world.second);
    last = out;
    for (const [{ tag, bay: { side } }] of homes) {
      const size = tag.getMaxScaleOnAxis();
      sizes.add(Math.round(size * 100) / 100);
      if (size > 1.001) nearest = Math.min(nearest, ...CORNERS.map((corner) => corner.clone().applyMatrix4(tag).x * side));
    }
  } });
  const areHome = [...homes].filter(([record, home]) => record !== ride.tagSwings.out && record.tag.equals(home)).length >= homes.size - 2;
  ride.dispose();
  return { rests, nearest, sizes: [...sizes].sort(), areHome };
}

test("on a ride tags swing out clear of the wagon, wait for the eyes, turn over, and go home", { timeout: 120_000 }, async () => {
  const { rests, nearest, sizes, areHome } = await watched(await opening, false);
  // A picture early or late.
  const shortest = Math.min(...rests), longest = Math.max(...rests);
  expect({ turned: rests.length >= 3, waits: shortest > ACT.out + ACT.flip / 2, isOverSoon: longest <= 2.5, isClear: nearest > OUT.clearOf - 1e-6, swings: sizes.length > 5, areHome }).toEqual({ turned: true, waits: true, isOverSoon: true, isClear: true, swings: true, areHome: true });
});
test("with less motion they are out or at home, and still turn over", { timeout: 120_000 }, async () => {
  const { rests, sizes } = await watched(await opening, true);
  expect({ turned: rests.length >= 3, sizes }).toEqual({ turned: true, sizes: [1, OUT.size] });
});
test("whoever tells a story holds a hall's lamplight back, and it comes back by itself", async () => {
  const world = await opening;
  world.startAgain({});
  const ride = await world.ride("head");
  const lamps = vi.spyOn(hallLamps, "set"), lampOf = () => lamps.mock.calls.findLast(([hall]) => hall === 0)![2];
  ride.tunnel.switchOn(ride.tunnel.halls[0]!);
  await world.step(ride, 3);
  const usual = lampOf();
  ride.tunnel.breath = () => 0.25;
  await world.step(ride, 1);
  const held = lampOf();
  ride.tunnel.breath = null;
  await world.step(ride, 1);
  const back = lampOf();
  ride.dispose();
  lamps.mockRestore();
  expect({ isLit: usual > 0, held: held / usual, isBack: back >= usual * 0.9 }).toEqual({ isLit: true, held: expect.closeTo(0.25, 1), isBack: true });
});
