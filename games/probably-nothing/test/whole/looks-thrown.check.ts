// Whatever somebody throws bounces off what it hits: a shelf and what is on it, and a duck, who says something about it.
import { expect } from "vitest";
import { DUCK_WORDS } from "../../src/story/duck-words.ts";
import { check } from "./check.ts";
import { boardRide, goToHall, onto } from "./look-around.ts";

/** Metres that a ball may be past the middle of a thing when it hits it. */
const PAST = 0.35;
/** Seconds from one throw to the next: more than a ball needs to get there. */
const EVERY = 2;
const THROWS = 12;

check("a thrown toy comes back from a shelf and from a duck, and the duck squeaks", async (game) => {
  await boardRide(game);
  const landings: Record<string, boolean> = {};
  for (const [what, hall] of [["shelf", 0.2], ["duck", 0.7]] as const) {
    await goToHall(game, hall);
    await game.step(1);
    // The wagon goes on by itself, and then the duck is behind it before the story is told.
    await game.page.evaluate(() => window.wholeLooks!.hold(true));
    await game.page.evaluate((what) => window.wholeLooks!.throwAt(what), what);
    await game.step(0.25);
    await game.picture(`thrown at a ${what}`);
    await game.step(1.5);
    const past = await game.page.evaluate(() => window.wholeLooks!.landed());
    game.log(`${what}: ${past?.toFixed(2)} m past it`);
    await game.page.evaluate(() => window.wholeLooks!.hold(false));
    landings[what] = past !== null && past < PAST;
  }
  const words = Object.values(DUCK_WORDS).map(([, text]) => text);
  await game.page.evaluate(() => window.wholeLooks!.hold(true));
  // While the story is told, or is about to be, a duck only squeaks, so it is hit again until it says something.
  let isToldWho = false;
  for (let throws = 0; throws < THROWS && !isToldWho; throws++) {
    await game.until("a time in which nobody speaks", ({ saying }) => saying === null, 15);
    await game.page.evaluate(() => window.wholeLooks!.throwAt("duck"));
    await game.step(EVERY);
    isToldWho = (await game.state()).said.some(({ text }) => words.some((word) => word.startsWith(text)));
  }
  expect({ ...landings, isToldWho }).toEqual({ shelf: true, duck: true, isToldWho: true });
}, { ...onto("genesis"), drawOneOf: 60 });
