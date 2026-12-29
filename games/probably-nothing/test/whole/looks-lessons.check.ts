// What a note explains comes up soon after it: whoever rides past can read it in time.
import { RIDE_NOTES } from "../../src/story/notes.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";

/** How far the wagon goes between two looks, in halls: 0.65 m. */
const STEP = 0.05;
/** Looks from which a note can be read, so 0.4 seconds without turning one's head. Notes right behind an arch had none on a telephone. */
const LEAST = 2;

for (const ride of LOOKED_AT) {
  const notes = RIDE_NOTES[ride as keyof typeof RIDE_NOTES] ?? [];
  if (notes.length === 0) continue;
  check(`the notes can be read in passing in the ride ${ride}`, async (game) => {
    /** In pixels. A mouse has the larger screen before it. */
    const readable = game.hand === "mouse" ? 12 : 8;
    await boardRide(game);
    await game.step(1);
    for (const { hall, note } of notes) {
      let looks = 0;
      for (let at = Math.max(0, hall - 0.8); at < hall + 0.9; at += STEP) {
        await goToHall(game, at);
        await game.step(1 / 30);
        const signs = await game.page.evaluate(() => window.wholeLooks!.signs(1));
        looks += Number(signs.some(({ text, largest, outside, covered }) => text.startsWith(`${note.title} `) && largest >= readable && outside < 0.05 && covered < 0.12));
      }
      game.log(`"${note.title}" can be read from ${looks} places`);
      if (looks < LEAST) await game.found(`"${note.title}" in hall ${hall} can be read from ${looks} places, and needs ${LEAST}.`);
    }
  }, { ...onto(ride), drawOneOf: 100000, sharpness: 0.5 });
}
