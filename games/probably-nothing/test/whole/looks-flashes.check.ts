// No light comes and goes faster than once a second: longest looked at in the halls that change their colour.
import { roomHalls } from "../../src/ride/rooms/index.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { flashesIn, quartersOf } from "./measure.ts";

/** Seconds that are looked at in a hall that changes, in any other, and between two pictures: fast enough to see something go to and fro four times a second. */
const WATCHES = { room: 3, other: 1.2, every: 0.1 };
/** The smallest window that has room for its buttons: only how bright it is counts. */
const SMALL = { width: 640, height: 360 };
/** Seconds until a wagon that is held stands. */
const STOPS_IN = 2.5;
/** From each of these the next two are seen as well. */
const EVERY = 3;
const QUARTERS = ["upper left", "upper right", "lower left", "lower right"];

for (const ride of LOOKED_AT) {
  check(`nothing flashes in the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    await game.step(5);
    const rooms = roomHalls(ride);
    const others = Array.from({ length: Math.ceil(halls / EVERY) }, (_, i) => i * EVERY).filter((hall) => !rooms.includes(hall));
    for (const hall of [...rooms, ...others]) {
      await goToHall(game, Math.max(0, hall - 0.2));
      // A lamp that goes past isn't one that flickers. A room is ridden through, for it changes as one goes.
      const isRidden = rooms.includes(hall);
      await game.page.evaluate((isHeld) => window.wholeLooks!.hold(isHeld), !isRidden);
      if (!isRidden) await game.step(STOPS_IN);
      const seen: number[][] = [];
      for (let at = 0; at < (isRidden ? WATCHES.room : WATCHES.other); at += WATCHES.every) {
        await game.step(WATCHES.every);
        seen.push(await quartersOf(await game.glimpse()));
      }
      for (const [quarter, name] of QUARTERS.entries()) {
        const brightness = seen.map((quarters) => quarters[quarter]!);
        const flashes = flashesIn(brightness, WATCHES.every);
        game.log(`hall ${hall}, ${name}: ${flashes} in a second, ${brightness.map((value) => value.toFixed(2)).join(" ")}`);
        if (flashes > LOOK_LIMITS.flashes) await game.found(`The ${name} quarter of the picture gets brighter and darker ${flashes} times in a second in hall ${hall}, and ${LOOK_LIMITS.flashes} may be.`);
        const { change, most } = LOOK_LIMITS.flickers;
        const flickers = isRidden ? 0 : flashesIn(brightness, WATCHES.every, change);
        if (flashes <= LOOK_LIMITS.flashes && flickers > most) await game.found(`Something flickers in the ${name} quarter of the picture in hall ${hall}, while the wagon stands: ${flickers} times in a second it gets brighter and darker, and ${most} may be.`);
      }
    }
  }, { ...onto(ride), drawOneOf: 100_000, size: SMALL, sharpness: 0.25, hands: ["mouse"] });
}
