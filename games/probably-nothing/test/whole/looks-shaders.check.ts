// The graphics card takes every shader of the game in the best quality, too. `WholeGame` asks it all the time, whatever is played, but everything else here is played in the lowest, and that has plainer ducks, no wood close by and none of the light from the walls.
import { expect } from "vitest";
import { ENVELOPE_RIDES } from "../../src/envelope/chapters.ts";
import { check } from "./check.ts";
import { DARK, ENDINGS } from "./endings.ts";
import { boardRide, goToHall, LOOKED_AT, onto } from "./look-around.ts";
import { Player, savedBefore } from "./story.ts";

const [BEST, PHONE] = ["quality=high", "quality=medium"];
/** As coarse as it gets: it is only about what is drawn with, and not about how it looks. */
const COARSE = { sharpness: 0.25, drawOneOf: 100_000, hands: ["mouse"] } as const;
/** Every place has more than this. Fewer, and nobody has looked. */
const LEAST = 40;
const isLookedAt = (linked: number) => linked > LEAST || linked;

for (const ride of LOOKED_AT) {
  const { address, save } = onto(ride);
  for (const quality of ride === "genesis" ? [BEST, PHONE] : [BEST]) check(`the graphics card takes every shader of the ride ${ride}, with ${quality}`, async (game) => {
    const halls = await boardRide(game);
    for (let hall = 0; hall < halls; hall++) {
      await goToHall(game, hall + 0.3);
      await game.glimpse();
    }
    expect(isLookedAt(await game.page.evaluate(() => window.wholeGraphics.linked))).toBe(true);
  }, { address: `${address}&${quality}`, save, ...COARSE });
}
for (const [room, save] of Object.entries({ "the room": savedBefore("genesis"), "the dark room": DARK })) check(`the graphics card takes every shader of ${room}`, async (game) => {
  await new Player(game).start();
  await game.step(1);
  await game.glimpse();
  expect(isLookedAt(await game.page.evaluate(() => window.wholeGraphics.linked))).toBe(true);
}, { address: `?${BEST}`, save, ...COARSE });
check("the graphics card takes every shader of the envelope", async (game) => {
  const player = new Player(game);
  await player.start();
  // What nobody does is done for them. From the middle of the last hall of a ride it is never far to the next, and after the last ride there is the kitchen.
  for (const ride of ENVELOPE_RIDES) {
    const halls = await game.page.evaluate(() => window.wholeLooks!.halls());
    for (let hall = 0; hall < halls; hall++) {
      await goToHall(game, hall);
      await game.glimpse();
    }
    await player.until(`what comes after the envelope's ${ride}`, ({ ride: now, things }) => now !== ride || things.some(({ id }) => id === "envelope-again"), { seconds: 400, meanwhile: player.goOn });
    await game.glimpse();
  }
  expect(isLookedAt(await game.page.evaluate(() => window.wholeGraphics.linked))).toBe(true);
}, { address: `?envelope&${BEST}`, ...COARSE });
for (const [card, { save, bringDown }] of Object.entries(ENDINGS)) check(`the graphics card takes every shader of the ending ${card}`, async (game) => {
  await bringDown(game, new Player(game));
  expect(isLookedAt(await game.page.evaluate(() => window.wholeGraphics.linked))).toBe(true);
}, { address: `?${BEST}`, save, ...COARSE, drawOneOf: 60 });
