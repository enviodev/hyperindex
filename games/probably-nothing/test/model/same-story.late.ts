import { expect, test } from "vitest";
import { QUIET_RIDES } from "../../src/ride/looks-of-rides.ts";
import { RIDES } from "../../src/together/rides.ts";
import { type Playful, tapsThrough } from "./toys-to-throw.ts";
import { openWorld, SCREENS } from "./world.ts";

const opening = openWorld();
/** Everybody who does more than they are asked to. */
const PLAYERS: Record<string, Playful> = { "taps all the time": { taps: "always" }, "taps each toy once": { taps: "once" }, "presses on twice": { taps: "never", isInAHurry: true } };

test.each(RIDES)("whoever taps the toys or presses on twice on the ride %s hears the same story as whoever does neither, and a tap ends in a squeak unless the ride is a quiet one", { timeout: 300_000 }, async (id) => {
  const world = await opening;
  const wrong: string[] = [];
  for (const [screen, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const { story } = await tapsThrough(world, id, { taps: "never" });
    let squeaks = 0;
    for (const [player, playful] of Object.entries(PLAYERS)) {
      world.startAgain({ size });
      const heard = await tapsThrough(world, id, playful);
      squeaks += heard.squeaks;
      if (heard.story.join() !== story.join()) wrong.push(`whoever ${player} on a ${screen} misses ${JSON.stringify(story.filter((line) => !heard.story.includes(line)))}`);
    }
    if (story.length === 0) wrong.push(`there is no story on a ${screen}`);
    if (squeaks === 0 && !QUIET_RIDES.includes(id)) wrong.push(`no tap gets to a duck on a ${screen}`);
  }
  expect(wrong).toEqual([]);
});

test("by the end of the third ride whoever taps each toy once has seen all that GM-9 does about it, and he does none of it twice", { timeout: 300_000 }, async () => {
  const world = await opening;
  const seen: Record<string, unknown> = {};
  for (const [screen, size] of Object.entries(SCREENS)) {
    let save = {};
    let answers: string[] = [];
    const doneAt: Record<string, number>[] = [];
    for (const id of ["genesis", "dao", "kitties"]) {
      world.startAgain({ size, save });
      answers = (await tapsThrough(world, id, { taps: "once" })).answers;
      save = structuredClone(world.services.save.data);
      doneAt.push({ ...world.services.save.data.caught });
    }
    seen[screen] = { answers: [...answers].sort(), isAnyTwice: doneAt.some((one, i) => Object.entries(one).some(([answer, at]) => i > 0 && doneAt[i - 1]![answer] !== undefined && doneAt[i - 1]![answer] !== at)) };
  }
  const all = { answers: ["drops", "looks", "wears"], isAnyTwice: false };
  expect(seen).toEqual({ computer: all, phone: all });
});
