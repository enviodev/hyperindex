// What the keys, the settings and the eyes do to a wagon on a real ride, which is what src/ride/rolling.ts is there for.
import { expect, test } from "vitest";
import type { Action } from "../../src/engine/input.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { openWorld, PICTURE, SCREENS } from "./world.ts";

const opening = openWorld();
/** A ride that rolls at its usual pace where nothing is told that holds it back, and somebody at the keys. */
async function rolling(ride: Ride, pace = 2) {
  const world = await opening;
  const press = async (action: Action) => {
    world.services.input.press(action);
    await world.step(ride, PICTURE);
    world.services.input.release(action);
  };
  ride.skipTo(4);
  world.point(0, 0);
  await press("go");
  await press("go");
  for (let seconds = 0; ride.speed < pace && seconds < 20; seconds += PICTURE) {
    await world.step(ride, PICTURE);
    if (ride.speed > 0.8 && !ride.fast) await press("go");
  }
  return { world, press };
}
const soon = (value: number) => Math.round(value * 100) / 100;

test("S stops the wagon softly, and S again before it stands goes back at once, without asking a third time", async () => {
  const ride = await (await opening).ride("genesis");
  const { world, press } = await rolling(ride);
  const from = ride.z;
  await press("back");
  await world.step(ride, 0.5);
  const isStillRolling = ride.speed > 0;
  await press("back");
  let furthest = ride.z;
  await world.step(ride, 6, () => (furthest = Math.min(furthest, ride.z)));
  expect({ isStillRolling, isSoft: from - furthest > 1.5, isGoingBack: ride.z > furthest + 2 }).toEqual({ isStillRolling: true, isSoft: true, isGoingBack: true });
  ride.dispose();
});

test("nothing goes on behind the settings, and the wagon is as fast after them as it was before", async () => {
  const ride = await (await opening).ride("genesis");
  const { world, press } = await rolling(ride);
  const [z, speed] = [ride.z, ride.speed];
  ride.pause();
  await world.step(ride, 2);
  const paused = { gone: soon(z - ride.z), speed: ride.speed };
  await press("pause");
  await world.step(ride, PICTURE);
  expect({ paused, isAsFast: Math.abs(ride.speed - speed) < 0.1 }).toEqual({ paused: { gone: 0, speed: 0 }, isAsFast: true });
  ride.dispose();
});

test("it has come to a stand by itself before anybody says that this is the end of the line, on a computer and on a phone with less motion", async () => {
  const world = await opening;
  const lasts: Record<string, boolean> = {};
  for (const [name, size] of [["computer", SCREENS.computer], ["still phone", { ...SCREENS.phone, isStill: true }]] as const) {
    world.startAgain({ size });
    const ride = await world.ride("genesis");
    ride.skipTo(1);
    ride.quests.leave();
    ride.z = ride.end + HALL_LENGTH / 2;
    world.services.input.press("go");
    let [before, last] = [0, Infinity];
    for (let seconds = 0; !ride.arrived && seconds < 30; seconds += PICTURE) {
      before = ride.speed;
      await world.step(ride, PICTURE);
      world.services.input.release("go");
      if (ride.arrived) last = before;
    }
    lasts[name] = last <= 0.05;
    ride.dispose();
  }
  expect(lasts).toEqual({ computer: true, "still phone": true });
});
