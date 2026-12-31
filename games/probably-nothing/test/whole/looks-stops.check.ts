// The wagon stands where a scene can be seen: neither its desk nor GM-9 is in front of it.
import { expect } from "vitest";
import { sightHalls } from "../../src/ride/sights/index.ts";
import { stopsOf } from "../../src/ride/stops.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";

/** Seconds in which a scene gets under way, and a view that goes round to it gets there. */
const SETTLES = 1.4;

for (const ride of LOOKED_AT) {
  check(`every scene can be seen from where the wagon stops for it in the ride ${ride}`, async (game) => {
    await boardRide(game);
    await game.step(1);
    const most = LOOK_LIMITS.behindWagon[game.hand];
    const hidden: string[] = [];
    for (const { kind, hall, z } of stopsOf(ride)) {
      if (kind !== "scene" || !sightHalls(ride).includes(hall)) continue;
      await goToHall(game, -z / HALL_LENGTH);
      // It would roll on in that time, and what is before a scene from there is another matter.
      await game.page.evaluate(() => window.wholeLooks!.hold(true));
      await game.step(SETTLES);
      const seen = await game.page.evaluate((hall) => window.wholeLooks!.sceneHidden(hall), hall);
      await game.page.evaluate(() => window.wholeLooks!.hold(false));
      game.log(`scene ${hall}: ${seen === null ? "not there" : `${Math.round(seen * 100)} % behind the wagon`}`);
      if (seen === null) hidden.push(`${hall}: the scene isn't there`);
      else if (seen > most) hidden.push(`${hall}: ${Math.round(seen * 100)} % of it is behind the wagon, and may be ${most * 100}`);
    }
    expect(hidden).toEqual([]);
  }, { ...onto(ride), ...UNDRAWN });
}
