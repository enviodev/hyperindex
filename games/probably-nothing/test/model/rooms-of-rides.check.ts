// What the sound is told when a ride begins: test/room.test.ts has what each room does with it.
import { expect, test } from "vitest";
import { LOOKS } from "../../src/ride/looks-of-rides.ts";
import { RIDES } from "../../src/together/rides.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();

test("every ride echoes in halls of its own kind, worked out while it loads, and the world is softer where people lost something", { timeout: 60_000 }, async () => {
  const world = await opening;
  const told: Record<string, unknown> = {};
  for (const id of RIDES) {
    world.startAgain({});
    const ride = await world.ride(id);
    told[id] = world.sounds.filter(({ name }) => ["prepareRooms", "setRoom", "setQuiet"].includes(name)).slice(0, 3).map(({ given }) => given[0]);
    ride.dispose();
  }
  const isSofter = (id: string) => ["peg", "halt", "weekend", "letters", "locks"].includes(id);
  expect(told).toEqual(Object.fromEntries(RIDES.map((id) => [id, [LOOKS[id].style, LOOKS[id].style, isSofter(id)]])));
});
