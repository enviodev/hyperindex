// Every board with a flap can be lifted from where the wagon stops for it, and nothing stands in front of what it says.
import { stopsOf } from "../../src/ride/stops.ts";
import { FLAPS, flapsOf } from "../../src/story/flap-words.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, onto, UNDRAWN } from "./look-around.ts";

/** Seconds that the longest answer takes. */
const HEARD = 12;

for (const ride of new Set(Object.values(FLAPS).map(({ ride }) => ride))) {
  check(`every flap can be lifted in the ride ${ride}`, async (game) => {
    await boardRide(game);
    for (const { id, hall, line } of flapsOf(ride)) {
      await goToHall(game, -stopsOf(ride).find((stop) => stop.kind === "flap" && stop.hall === hall)!.z / HALL_LENGTH);
      await game.step(1.5);
      await game.picture(`${id}-asks`);
      await game.press(`flap-${id}`);
      await game.step(1.5);
      await game.picture(`${id}-answers`);
      await game.until(`GM-9 says "${line[1]}"`, ({ said }) => said.some(({ text }) => line[1].startsWith(text) || text === line[1]), HEARD);
    }
  }, { ...onto(ride), ...UNDRAWN });
}
