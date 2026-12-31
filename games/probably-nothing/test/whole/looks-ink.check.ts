// A sunbeam goes before what is written in it, and the words still stand out from their paper.
import { check } from "./check.ts";
import { boardRide, goToHall, onto } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { inkOf } from "./measure.ts";

/** What stood in the brightest beams, and how many halls from the start that is seen. */
const IN_A_BEAM = { kitties: { "Next year's plan": 5.1 }, genesis: { "Off to the internet": 1, "Page one": 2.4 }, letters: { "To somebody": 5.3 }, jpegs: { "The whole plan": 5.55 }, merge: { "Did it work?": 6.35 } };
const LEAST = LOOK_LIMITS.inkInSun;
/** Seconds until the curtain is up. */
const OPENS = 3;

for (const [ride, signs] of Object.entries(IN_A_BEAM)) {
  check(`what is written in a sunbeam can be read in the ride ${ride}`, async (game) => {
    await boardRide(game);
    await game.step(OPENS);
    for (const [text, halls] of Object.entries(signs)) {
      await goToHall(game, halls);
      await game.step(0.4);
      const sign = (await game.page.evaluate(() => window.wholeLooks!.signs(1))).find((one) => one.text.startsWith(text));
      if (!sign) return void (await game.found(`"${text}" isn't where it was.`));
      const picture = await game.picture(text);
      const ink = await inkOf(picture, sign.largestLine);
      game.log(`"${text}" has a contrast of ${ink.toFixed(2)}`);
      if (ink < LEAST) await game.found(`The sun washes out "${sign.text}": its ink has a contrast of ${ink.toFixed(2)}, and needs ${LEAST}.`, sign.spot);
    }
  }, { ...onto(ride), hands: ["mouse"], drawOneOf: 1000, sharpness: 1 });
}
