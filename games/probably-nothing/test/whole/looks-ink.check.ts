// A sunbeam goes before what is written in it, and the words still stand out from their paper.
import { check } from "./check.ts";
import { boardRide, goToHall, onto } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import type { Sign } from "./look-probe.ts";
import { inkOf } from "./measure.ts";

/** What stood in the brightest beams, and how many halls from the start it comes into view. */
const IN_A_BEAM = { kitties: { "Next year's plan": 5.1 }, genesis: { "Off to the internet": 1, "Page one": 2.4 }, letters: { "To somebody": 4.4 }, jpegs: { "The whole plan": 5.55 }, merge: { "Did it work?": 6.35 } };
const LEAST = LOOK_LIMITS.inkInSun;
/** Halls from one look to the next, and to the last of them. A sign is looked at once its letters are large enough to be read: of smaller ones the picture has no ink left, in the sun or out of it. */
const [STEP, FURTHEST] = [0.1, 1.2];
/** Pixels that its largest letters are high by then. */
const LARGE = 10;
/** Seconds until the curtain is up. */
const OPENS = 3;

for (const [ride, signs] of Object.entries(IN_A_BEAM)) {
  check(`what is written in a sunbeam can be read in the ride ${ride}`, async (game) => {
    await boardRide(game);
    await game.step(OPENS);
    for (const [text, halls] of Object.entries(signs)) {
      let sign: Sign | undefined;
      for (let on = 0; on <= FURTHEST && !sign; on += STEP) {
        await goToHall(game, halls + on);
        await game.step(0.4);
        sign = (await game.page.evaluate(() => window.wholeLooks!.signs(1))).find((one) => one.text.startsWith(text) && one.largest >= LARGE && one.outside === 0 && one.covered === 0);
      }
      if (!sign) return void (await game.found(`"${text}" isn't where it was, or never both large enough to be read and free of what is before it.`));
      const picture = await game.picture(text);
      const ink = await inkOf(picture, sign.largestLine);
      game.log(`"${text}" has a contrast of ${ink.toFixed(2)}`);
      if (ink < LEAST) await game.found(`The sun washes out "${sign.text}": its ink has a contrast of ${ink.toFixed(2)}, and needs ${LEAST}.`, sign.spot);
    }
  }, { ...onto(ride), hands: ["mouse"], drawOneOf: 1000, sharpness: 1 });
}
