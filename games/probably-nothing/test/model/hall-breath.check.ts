import { expect, test, vi } from "vitest";
import { hallLamps } from "../../src/world/hall-light.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();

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
