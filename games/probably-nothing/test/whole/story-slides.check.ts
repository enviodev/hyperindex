// One finger is all there is on a phone: it slides to look about, wherever it comes down, and stays to see something from near.
import { expect } from "vitest";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Player, savedBefore } from "./story.ts";

/** Shares of the picture that a finger comes down at: on the wall, in the middle of everything, and on what stands at the foot of it. */
const STARTS = [[0.5, 0.2], [0.5, 0.45], [0.35, 0.62], [0.5, 0.75], [0.6, 0.9]] as const;

/** Slides to the right, back to the left, down and up, at once and after a moment that is not yet a rest. Tells what didn't go along. */
async function slideAbout(game: WholeGame): Promise<string[]> {
  const { width, height } = game.size;
  const wrong: string[] = [];
  for (const [i, [x, y]] of STARTS.entries()) {
    const rests = i % 2 ? 0 : 0.15;
    for (const [way, across, down] of [["right", 0.3, 0], ["left", -0.3, 0], ["down", 0, 0.08], ["up", 0, -0.08]] as const) {
      const before = await game.state();
      const from = { x: width * x, y: height * y };
      await game.down(from);
      await game.step(rests);
      for (let step = 1; step <= 6; step++) {
        await game.move({ x: from.x + (across * width * step) / 6, y: from.y + (down * height * step) / 6 }, true);
        await game.step(1 / 30);
      }
      const { held } = await game.state();
      await game.up();
      await game.step(0.7);
      const now = await game.state();
      const [left, up] = [now.view.left - before.view.left, now.view.up - before.view.up];
      const goes = across ? left * Math.sign(across) : up * Math.sign(down);
      const strays = Math.abs(across ? up : left);
      const pressed = now.pressed.slice(before.pressed.length);
      const told = `${way} from ${Math.round(from.x)}, ${Math.round(from.y)}${rests ? " after a moment" : ""}: ${Math.round(goes)} degrees along, ${Math.round(strays)} aside${pressed.length ? `, and presses ${pressed.join(", ")}` : ""}`;
      game.log(held ? `${told}, with ${held} in the hand` : told);
      // Whoever has got hold of a thing means that.
      if (held) continue;
      if (goes < (across ? 6 : 2) || strays > 3 || pressed.length) wrong.push(told);
    }
  }
  return wrong;
}
/** Stays where it is, and then goes to the right. Tells how much nearer everything comes, whether the picture goes along, and what the browser has selected by then. */
async function hold(game: WholeGame): Promise<{ comesNearer: boolean; goesAlong: boolean; goesBack: boolean; selected: string; selectable: string[] }> {
  const at = { x: game.size.width * 0.5, y: game.size.height * 0.3 };
  await game.step(2);
  const before = (await game.state()).view.high;
  await game.down(at);
  await game.step(1.5);
  const { high: held, left } = (await game.state()).view;
  await game.picture("held");
  const { selected, selectable } = await game.page.evaluate(() => ({
    selected: String(getSelection()),
    selectable: [...document.querySelectorAll("body, body *")].filter((element) => element.textContent && !["SCRIPT", "STYLE", "NOSCRIPT"].includes(element.tagName) && getComputedStyle(element).userSelect !== "none").map((element) => element.id || element.tagName),
  }));
  await game.move({ x: at.x + game.size.width * 0.35, y: at.y }, true);
  await game.step(0.6);
  const along = (await game.state()).view;
  await game.picture("held, and gone along");
  await game.up();
  await game.step(2);
  game.log(`goes along: ${(left - along.left).toFixed(1)} degrees to the right, and is ${along.high.toFixed(1)} high`);
  game.log(`held: ${[before, held, (await game.state()).view.high].map((high) => high.toFixed(1)).join(", ")} degrees high, can be selected: ${selectable.join(", ")}`);
  // On something written it may come nearer still.
  return { comesNearer: held < before * 0.7, goesAlong: left - along.left > 3 && along.high - held < 2, goesBack: Math.abs((await game.state()).view.high - before) < 2, selected, selectable };
}
const HELD = { comesNearer: true, goesAlong: true, goesBack: true, selected: "", selectable: [] };

check("a finger slides to look about and stays to come closer, in the room", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.look(3);
  expect({ wrong: await slideAbout(game), held: await hold(game) }).toEqual({ wrong: [], held: HELD });
}, { save: savedBefore("dao"), hands: ["touch"], drawOneOf: 60 });

check("a finger slides to look about and stays to come closer, on the wagon", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("the wagon rolling along", ({ wagon }) => wagon?.quest === null && wagon.speed > 1);
  await game.swipe(0.5);
  expect({ wrong: await slideAbout(game), held: await hold(game) }).toEqual({ wrong: [], held: HELD });
}, { address: "?ride=genesis&hall=1", hands: ["touch"], drawOneOf: 60 });

check("a finger slides to look about where there is something to do", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("a quest", ({ wagon }) => wagon?.quest !== null, 200);
  await player.look(3);
  expect(await slideAbout(game)).toEqual([]);
}, { address: "?ride=genesis&hall=2", hands: ["touch"], drawOneOf: 60 });
