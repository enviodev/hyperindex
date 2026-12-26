import type { WholeGame } from "./driver.ts";
import { type RideId, RIDES, savedBefore } from "./story.ts";

/** Every ride that has looks of its own. `WHOLE_RIDES=defi,peg` takes only those. */
export const LOOKED_AT: readonly string[] = process.env["WHOLE_RIDES"]?.split(",") ?? [...RIDES, "morning"];
/** An address only leads to these once they have been ridden: src/together/visit.ts. */
const KEPT: readonly string[] = ["head", "locks"];
/** Straight to its first hall, as somebody who has ridden all before it, or all there are if it is kept from anybody else. */
export const onto = (ride: string) => ({ address: `?ride=${ride}&hall=0`, save: savedBefore(KEPT.includes(ride) ? "morning" : (ride as RideId | "morning")) });
/** Measured, and hardly ever drawn. */
export const UNDRAWN = { drawOneOf: 100_000 };

/** From the first screen onto a ride, by its address. Tells how many halls it has. */
export async function boardRide(game: WholeGame): Promise<number> {
  await game.pressButton(/START|GO ON/);
  await game.until("the ride", ({ place }) => place === "ride", 60);
  return game.page.evaluate(() => window.wholeLooks!.halls());
}
/** To so many halls from the start, and one picture on from there, so that what comes into sight there has come. */
export async function goToHall(game: WholeGame, halls: number): Promise<void> {
  await game.page.evaluate((halls) => window.wholeLooks!.goTo(halls), halls);
  await game.step(1 / 30);
}
