// What hangs in the room can be read: a mouse that rests on it brings the view closer by itself, and a tap does it on a phone.
import { expect } from "vitest";
import { check } from "./check.ts";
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
    await player.look(1.2);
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
  expect({ isCloser: close > far * 2, isBack: Math.abs((await size()) / far - 1) < 0.15 }).toEqual({ isCloser: true, isBack: true });
}, { save: savedBefore("defi", { byHand: ["genesis-blocks", "dao-bell", "kitties-envelope"], keepsakes: ["genesis", "dao", "kitties"] }), sharpness: 1 });
