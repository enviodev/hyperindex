// GM-9 is always there to be seen, and never in front of anything that is to be read.
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto, UNDRAWN } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";

/** Shares of the picture where the pointer is, and so the way that the head turns. */
const LOOKS = [0.5, 0.03, 0.97];
for (const ride of LOOKED_AT) {
  check(`GM-9 is in the picture and covers no words in the ride ${ride}`, async (game) => {
    const { width, height } = game.size;
    const halls = await boardRide(game);
    const told = new Set<string>();
    for (const look of LOOKS) {
      const at = { x: width * look, y: height * 0.45 };
      if (game.hand === "mouse") await game.move(at);
      else if (look !== 0.5) await game.down(at);
      for (let from = 0; from < halls; from += 2) {
        await goToHall(game, from);
        const { outside, signs } = await game.page.evaluate((least) => ({ outside: window.wholeLooks!.storytellerOutside(), signs: window.wholeLooks!.signs(least) }), LOOK_LIMITS.words.sign[game.hand]);
        if (look === 0.5 && outside > 0 && !told.has("outside")) {
          // The view may still be on its way back from what it was turned to in the hall before.
          await game.step(2);
          const settled = await game.page.evaluate(() => ({ outside: window.wholeLooks!.storytellerOutside(), isGlancing: window.wholeLooks!.isGlancing() }));
          // Held upright, a picture has no room for a scene beside the line and for the wagon.
          if (settled.isGlancing) game.log(`in hall ${from} the view is turned to something, and GM-9 has ${settled.outside} corners outside`);
          else if (settled.outside > 0) {
            told.add("outside");
            await game.found(`In hall ${from} a part of GM-9 is outside of the picture.`, { x: width / 2, y: height * 0.8 });
          }
        }
        // A tag beside the line goes by behind him. What is on the wagon and what is said stay there.
        for (const { text, spot, by } of signs.filter(({ isAboard, covered, by }) => isAboard && covered > 0 && by?.includes("gm9"))) {
          if (told.has(text)) continue;
          told.add(text);
          await game.found(`GM-9 stands before "${text.slice(0, 80)}" in hall ${from}: ${by}.`, spot);
        }
      }
      if (game.hand === "touch" && look !== 0.5) await game.up();
    }
  }, { ...onto(ride), ...UNDRAWN, sharpness: LOOK_LIMITS.proofs });
}
