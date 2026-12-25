// No light comes and goes faster than once a second: in the halls that change their colour, and in one that doesn't.
import { roomHalls } from "../../src/ride/rooms/index.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { flashesIn, quartersOf } from "./measure.ts";

/** Seconds that are looked at in each hall, and between two pictures: fast enough to see something go to and fro four times a second. */
const WATCHES = { seconds: 3, every: 0.1 };
/** The smallest window that has room for its buttons: only how bright it is counts. */
const SMALL = { width: 640, height: 360 };
/** A hall that nobody has painted. */
const ORDINARY = 20;
const QUARTERS = ["upper left", "upper right", "lower left", "lower right"];

for (const ride of LOOKED_AT) {
  check(`nothing flashes in the ride ${ride}`, async (game) => {
    await boardRide(game);
    await game.step(5);
    for (const hall of [...roomHalls(ride), ORDINARY]) {
      await goToHall(game, hall - 0.2);
      const seen: number[][] = [];
      for (let at = 0; at < WATCHES.seconds; at += WATCHES.every) {
        await game.step(WATCHES.every);
        seen.push(await quartersOf(await game.glimpse()));
      }
      for (const [quarter, name] of QUARTERS.entries()) {
        const brightness = seen.map((quarters) => quarters[quarter]!);
        const flashes = flashesIn(brightness, WATCHES.every);
        game.log(`hall ${hall}, ${name}: ${flashes} in a second, ${brightness.map((value) => value.toFixed(2)).join(" ")}`);
        if (flashes > LOOK_LIMITS.flashes) await game.found(`The ${name} quarter of the picture gets brighter and darker ${flashes} times in a second in hall ${hall}, and ${LOOK_LIMITS.flashes} may be.`);
      }
    }
  }, { ...onto(ride), drawOneOf: 100_000, size: SMALL, sharpness: 0.25, hands: ["mouse"] });
}
