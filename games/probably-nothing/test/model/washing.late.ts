// Whether the long ways in which nobody speaks have something in them that anybody sees. About two minutes.
import { expect, test } from "vitest";
import { bookOf } from "../../src/ride/hall-book.ts";
import { RIDES } from "../../src/together/rides.ts";
import { attend } from "./attention.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
/** The share of an upright picture that stirs at once. */
const SEEN = 0.008;
const RIDES_WITH_WASHING = RIDES.filter((ride) => bookOf(ride).some(({ owner }) => owner === "washing over the line"));

test.each(RIDES_WITH_WASHING)("washing that the wagon blows at is seen on a phone on the ride %s", async (ride) => {
  const { attended } = await attend(await opening, { ride, player: "does it", screen: "phone" });
  const moved = attended.surprises.filter(({ kind }) => kind === "washing").map(({ moves }) => moves!);
  expect({ hasSwung: moved.length > 0, isSeen: Math.max(...moved) >= SEEN || moved }).toEqual({ hasSwung: true, isSeen: true });
});
