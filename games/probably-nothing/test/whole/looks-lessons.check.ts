// What a note explains comes up soon after it: whoever rides past can read it in time.
import { RIDE_NOTES } from "../../src/story/notes.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";
import { LOOK_LIMITS } from "./look-limits.ts";

/** How far the wagon goes between two looks, in halls: 0.65 m. */
const STEP = 0.05;
const LEAST = LOOK_LIMITS.lessonReadFrom;

for (const ride of LOOKED_AT) {
  const notes = RIDE_NOTES[ride as keyof typeof RIDE_NOTES] ?? [];
  if (notes.length === 0) continue;
  check(`the notes can be read in passing in the ride ${ride}`, async (game) => {
    /** In pixels. A mouse has the larger screen before it. */
    const readable = LOOK_LIMITS.words.sign[game.hand];
    await boardRide(game);
    await game.step(1);
    const last = await game.page.evaluate(() => window.wholeLooks!.halls()) - 1;
    for (const { hall, note } of notes) {
      let looks = 0;
      // A jump goes no further than the start of the last hall. Beyond it every look would be from the same place.
      for (let at = Math.max(0, hall - 0.8); at < hall + 0.9 && at <= last; at += STEP) {
        await goToHall(game, at);
        await game.step(1 / 30);
        const signs = await game.page.evaluate(() => window.wholeLooks!.signs(1));
        looks += Number(signs.some(({ text, largest, outside, covered }) => text.startsWith(`${note.title} `) && largest >= readable && outside < 0.05 && covered < LOOK_LIMITS.words.covered));
      }
      game.log(`"${note.title}" can be read from ${looks} places`);
      if (looks < LEAST) await game.found(`"${note.title}" in hall ${hall} can be read from ${looks} places, and needs ${LEAST}.`);
    }
  }, { ...onto(ride), drawOneOf: 100000, sharpness: 0.5 });
}
