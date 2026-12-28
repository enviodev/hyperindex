// What hangs in the room can be read: a mouse that rests on it brings the view closer by itself, and a tap does it on a phone.
import { expect } from "vitest";
import { check } from "./check.ts";
import { boardRide, goToHall, onto } from "./look-around.ts";
import { Player, savedBefore } from "./story.ts";

check("the evidence on the shelf comes close enough to be read, and the room comes back", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.look(12);
  const { width, height } = game.size;
  const spot = async (thing: string) => (await game.state()).things.find(({ id }) => id === thing)!;
  /** From the shelf to the postcard over it, in the picture. */
  const size = async () => {
    const [shelf, postcard] = [await spot("shelf"), await spot("postcard")];
    return Math.hypot(shelf.x - postcard.x, shelf.y - postcard.y);
  };
  if (game.hand === "touch") {
    await game.down({ x: width * 0.98, y: height * 0.5 });
    await player.look(0.5);
    await game.up();
    await player.look(1);
  }
  const { x, y } = await spot("shelf");
  const far = await size();
  if (game.hand === "mouse") await game.move({ x, y });
  else await game.tap({ x, y });
  await player.look(4);
  await game.picture("close");
  const close = await size();
  if (game.hand === "mouse") await game.move({ x: width * 0.45, y: height * 0.9 });
  else await game.tap({ x: width / 2, y: height * 0.5 });
  await player.look(4);
  await game.picture("back");
  expect({ isCloser: close > far * 1.8, isBack: (await size()) < close * 0.65 }).toEqual({ isCloser: true, isBack: true });
}, { save: savedBefore("defi", { byHand: ["genesis-blocks", "dao-bell", "kitties-envelope"], keepsakes: ["genesis", "dao", "kitties"] }), sharpness: 1 });

/** Pixels that the letters of the second line on a tag need on a phone to be read. */
const SMALL_PRINT = 9;
check("a finger that stays on a tag brings it close enough to read its small print", async (game) => {
  await boardRide(game);
  await game.step(3);
  await goToHall(game, 1);
  await game.step(0.6);
  const tag = async () => (await game.page.evaluate(() => window.wholeLooks!.signs(1))).find(({ text }) => text.startsWith("Farm fresh"))!;
  const far = await tag();
  await game.down(far.spot);
  await game.step(3);
  const { smallest, outside } = await tag();
  await game.picture("held");
  await game.up();
  game.log(`small print: ${far.smallest.toFixed(1)} pixels, and held ${smallest.toFixed(1)}`);
  expect({ isWhole: outside === 0, isRead: smallest > SMALL_PRINT }).toEqual({ isWhole: true, isRead: true });
}, { ...onto("defi"), drawOneOf: 100000, hands: ["touch"] });
