import { afterAll, expect, test } from "vitest";
import { ChosenByEye } from "../../src/engine/chosen-by-eye.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { RIDES } from "../../src/together/rides.ts";
import { openMisplaced } from "../shared/misplaced.ts";
import { isOnPurpose } from "../shared/on-purpose.ts";
import { floating, TRIED_AT } from "./faults.ts";
import { paperOf } from "./recording-canvas.ts";
import { openWorld, PICTURE } from "./world.ts";

const opening = openWorld();
let ride: Ride | null = null;
const probe = openMisplaced(() => ride, (picture) => paperOf(picture)?.letterings.map(({ text }) => text) ?? []);
afterAll(() => ride?.dispose());

/** Everything that is where it can't be, a hall further, as somebody comes into it. */
async function misplacedIn(id: string, hall: number): Promise<string[]> {
  const world = await opening;
  ride!.skipTo(hall);
  await world.step(ride!, PICTURE);
  return probe.misplacedIn(hall).filter((wrong) => !isOnPurpose(wrong, { ride: id, hall, isLast: hall === ride!.tunnel.halls.length - 1 })).map(({ what, thing, at }) => `hall ${hall}: "${thing}" ${what}, at ${at.map((metres) => metres.toFixed(1)).join(", ")}`);
}

test.each(RIDES)("everything is where it belongs in the ride %s", async (id) => {
  ride?.dispose();
  ride = await (await opening).ride(id);
  const wrong: string[] = [];
  for (let hall = 0; hall < ride.tunnel.halls.length; hall++) wrong.push(...(await misplacedIn(id, hall)));
  expect(wrong).toEqual([]);
});
test("a hall is whole though the last picture showed only another one", async () => {
  const world = await opening;
  const { ride: id, fromHall } = TRIED_AT;
  ride?.dispose();
  ride = await world.ride(id);
  ride.skipTo(fromHall);
  await world.step(ride, PICTURE);
  // As before a picture is drawn, but the eye looks back the way it came.
  const back = world.services.gfx.camera.clone();
  back.rotateY(Math.PI);
  back.updateMatrixWorld();
  ride.scene.traverse((node) => {
    if (node instanceof ChosenByEye) node.update(back);
  });
  expect(probe.misplacedIn(fromHall).filter((wrong) => !isOnPurpose(wrong, { ride: id, hall: fromHall, isLast: false })).map(({ what, thing }) => `"${thing}" ${what}`)).toEqual([]);
});
test("a box in the air is found, and a crumb isn't", async () => {
  const { ride: id, fromHall } = TRIED_AT;
  const found: Record<string, boolean> = {};
  for (const metres of [0.5, 0.13, 0.03]) {
    ride?.dispose();
    const world = await opening;
    ride = await world.ride(id);
    ride.skipTo(fromHall);
    floating(metres)(world, ride);
    found[metres] = (await misplacedIn(id, fromHall)).some((wrong) => wrong.includes("a box on trial"));
  }
  expect(found).toEqual({ 0.5: true, 0.13: true, 0.03: false });
});
