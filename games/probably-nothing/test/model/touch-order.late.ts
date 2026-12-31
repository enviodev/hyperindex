import { expect, test, vi } from "vitest";
import type { Grip } from "../../src/play/hands.ts";
import { waysOf } from "../../src/play/touch-order.ts";
import { RIDES } from "../../src/together/rides.ts";
import { beginEvening } from "./evening.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();

test("everything that can be touched, on every ride and in the first room, can be had by mouse, finger and key, and has a name for whoever has the screen read to them", { timeout: 300_000 }, async () => {
  const world = await opening;
  const { Hands } = await import("../../src/play/hands.ts");
  const known = new Set<string>();
  const { add } = Hands.prototype;
  const spy = vi.spyOn(Hands.prototype, "add").mockImplementation(function (this: InstanceType<typeof Hands>, grip: Grip) {
    known.add(grip.id);
    add.call(this, grip);
  });
  for (const id of RIDES) {
    world.startAgain({});
    const ride = await world.ride(id);
    await world.step(ride, 1);
    ride.dispose();
  }
  const onRides = known.size;
  world.startAgain({});
  const evening = await beginEvening(world);
  for (let i = 0; i < 3000 && !evening.room; i++) await evening.goOn();
  for (let i = 0; i < 90; i++) await evening.goOn();
  spy.mockRestore();
  const without = [...known].filter((id) => Object.values(waysOf(id) ?? { none: "" }).some((words) => words.length === 0));
  expect({ without, areRidesSeen: onRides > 60, isRoomSeen: known.size > onRides + 5 }).toEqual({ without: [], areRidesSeen: true, isRoomSeen: true });
});
