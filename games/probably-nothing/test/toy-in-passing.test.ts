// Whoever drives by key and takes a forgotten toy in passing rides on once they have put it back.
import { expect, test } from "vitest";
import type { LyingToy } from "../src/ride/lying-toys.ts";
import type { Ride } from "../src/ride/ride.ts";
import { TOYS } from "../src/toys/toys.ts";
import { tap } from "./model/play.ts";
import { openWorld } from "./model/world.ts";

/** What the test has to get at, and the game keeps to itself. */
interface Inside {
  grip: { enabled: boolean; onPress(): void };
}
test("a toy that is taken in passing stops the wagon for as long as it is held, and no longer", { timeout: 60_000 }, async () => {
  const world = await openWorld();
  world.startAgain({ seed: 3 });
  const { at: { hall } } = TOYS.find(({ isOn, at: { ride } }) => isOn && ride === "kitties")!;
  const ride: Ride = await world.ride("kitties");
  const [toy] = (ride as unknown as { lyingToys: LyingToy[] }).lyingToys;
  ride.skipTo(hall);
  // It stands for a moment before it sets off.
  await world.step(ride, 1);
  tap(world, "go");
  await world.step(ride, 1.5);
  const { grip } = toy as unknown as Inside;
  const isInReach = grip.enabled && ride.speed > 0;
  grip.onPress();
  await world.step(ride, 6);
  const { speed, z } = ride;
  toy!.drop();
  await world.step(ride, 3);
  ride.dispose();
  expect({ isInReach, held: speed, goesOn: z - ride.z > 2 }).toEqual({ isInReach: true, held: 0, goesOn: true });
});
