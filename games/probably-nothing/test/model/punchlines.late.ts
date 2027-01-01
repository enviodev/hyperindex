import { expect, test } from "vitest";
import { RIDES } from "../../src/together/rides.ts";
import { punchlinesOnPhone } from "./punchlines.ts";
import { openWorld } from "./world.ts";

test("on a phone every ride has a punchline for somebody who points at nothing, and none goes before it has been read", async () => {
  const world = await openWorld(), cut: string[] = [], without: string[] = [];
  for (const ride of RIDES) {
    const one = await punchlinesOnPhone(world, ride);
    cut.push(...one.cut);
    if (one.read === 0) without.push(ride);
  }
  expect({ cut, without }).toEqual({ cut: [], without: [] });
});
