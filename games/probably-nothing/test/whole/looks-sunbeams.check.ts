// The sun does the lighting: in every ride enough of what one sees is in a beam, or in the patch where one lands.
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";

/** Their beams are few, slim and cool. */
const QUIET: readonly string[] = ["peg", "halt", "weekend", "letters"];
/** Halls between two that are looked at: one more than a round of `sunshine` in src/world/hall-plan.ts, so that all kinds are seen. */
const EVERY = 5;
/** Of a hall, for the arch at its start to be behind. */
const INTO = 0.12;
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

for (const ride of LOOKED_AT) {
  check(`the sun comes into the ride ${ride}`, async (game) => {
    const halls = await boardRide(game);
    const shares: number[] = [];
    for (let hall = 0; hall < halls - 1; hall += EVERY) {
      await goToHall(game, hall + INTO);
      await game.step(0.3);
      shares.push(await game.page.evaluate(() => {
        window.wholeProbe!.drawOneOf(1);
        return window.wholeLooks!.sunlit();
      }));
    }
    const mean = shares.reduce((sum, share) => sum + share, 0) / shares.length;
    game.log(`In sunlight: ${percent(mean)}, by hall ${shares.map(percent).join(" ")}`);
    const least = LOOK_LIMITS.sunlit[ride === "morning" ? "morning" : QUIET.includes(ride) ? "quiet" : "usual"];
    if (mean < least) await game.found(`This ride is lit flatly: only ${percent(mean)} of what one sees is in sunlight, and ${percent(least)} has to be.`);
  }, { ...onto(ride), ...UNDRAWN, sharpness: 0.5, hands: ["mouse"] });
}
