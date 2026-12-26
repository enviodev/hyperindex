// Nothing floats, sticks through a wall, stands in the wagon's way or in another thing, in any hall of any ride.
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS, ON_PURPOSE } from "./look-limits.ts";
import type { Misplaced } from "./look-probe.ts";

type Placed = Misplaced & { hall: number };
/** Metres into the last hall. */
const END = 11;
/** Halls before a thing from which it is photographed. */
const LOOKS_FROM = 0.3;
/** A scene moves, and has shown all of it after so many seconds. The wagon may come by at any of them. */
const SCENE_SECONDS = 7;

for (const ride of LOOKED_AT) {
  check(`everything is where it belongs in the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    /** The same fault of the same thing is told once, with all of its halls. */
    const found = new Map<string, [Placed, ...Placed[]]>();
    for (let hall = 0; hall < halls; hall++) {
      await goToHall(game, hall);
      const misplaced = () => game.page.evaluate((hall) => window.wholeLooks!.misplacedIn(hall), hall);
      const all = await misplaced();
      if (await game.page.evaluate((hall) => window.wholeLooks!.hasScene(hall), hall)) {
        await game.page.evaluate(() => window.wholeLooks!.hold(true));
        for (let second = 0; second < SCENE_SECONDS; second++) {
          await game.step(1);
          // What somebody throws or drops may well be in the air.
          for (const later of await misplaced()) if (later.what !== "floats" && !all.some(({ what, thing }) => what === later.what && thing === later.thing)) all.push(later);
        }
        await game.page.evaluate(() => window.wholeLooks!.hold(false));
      }
      for (const wrong of all) {
        if (ON_PURPOSE.some(({ what, thing, halls }) => what === wrong.what && thing.test(wrong.thing) && (!halls || halls.includes(`${ride} ${hall}`)))) continue;
        // The end of the line is a wall across it, with a plate on it.
        if (hall === halls - 1 && wrong.at[2] > END) continue;
        const key = `${wrong.what} ${wrong.thing}`;
        const before = found.get(key);
        if (before) before.push({ ...wrong, hall });
        else found.set(key, [{ ...wrong, hall }]);
        game.log(`hall ${hall}: ${JSON.stringify(wrong)}`);
      }
    }
    for (const [{ hall, what, thing, at: [x, y, into], size, how }, ...others] of found.values()) {
      await goToHall(game, Math.max(0, hall + into / 13 - LOOKS_FROM));
      const side = Math.abs(x) < 0.5 ? "over the track" : `${Math.abs(x).toFixed(1)} m to the ${x < 0 ? "left" : "right"}`;
      await game.found(`"${thing}" ${what} in hall ${hall}, ${side}, ${y.toFixed(1)} m up, ${into.toFixed(1)} m into the hall. It is ${size.map((metres) => metres.toFixed(2)).join(" x ")} m.${how ? ` ${how}.` : ""}${others.length > 0 ? ` The same in ${others.length} more places, halls ${[...new Set(others.map((other) => other.hall))].join(", ")}.` : ""}`);
    }
  }, { ...onto(ride), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs, hands: ["mouse"] });
}
