// The wagon goes where somebody looks: on, up to a thing, and back. Nobody has to find a lever.
import { expect } from "vitest";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Player } from "./story.ts";

/** Turns the head by about so many degrees, left if more than nothing, as a mouse at the edge does, or a finger that swipes. */
async function turnTo(game: WholeGame, degrees: number): Promise<void> {
  const { width, height } = game.size;
  for (let tries = 0; tries < 60; tries++) {
    const { turned } = (await game.state()).wagon!;
    const left = degrees - turned;
    if (Math.abs(left) < 12) break;
    if (game.hand === "touch") await game.swipe(Math.max(-0.5, Math.min(0.5, left / 110)));
    else {
      await game.move({ x: left > 0 ? 3 : width - 3, y: height * 0.35 });
      await game.step(0.1);
    }
  }
  if (game.hand === "mouse") await game.move({ x: width / 2, y: height * 0.35 });
}

check("the wagon rolls on while somebody looks ahead, stands while they look aside, and rolls back while they look behind", async (game) => {
  const player = new Player(game);
  await player.start();
  const rolling = await player.rideUntil("the wagon rolling", ({ wagon }) => wagon!.speed > 2);
  await turnTo(game, 70);
  const aside = await player.look(4);
  await game.picture("aside");
  await turnTo(game, 172);
  const behind = await player.look(3);
  await game.picture("behind");
  await turnTo(game, 0);
  const again = await player.until("the wagon rolling on again", ({ wagon }) => wagon!.speed > 1, { seconds: 15 });
  expect({ rolling: rolling.wagon!.speed > 2, aside: aside.wagon!.speed, isBack: behind.wagon!.speed < -0.5, again: again.wagon!.speed > 1 }).toEqual({ rolling: true, aside: 0, isBack: true, again: true });
}, { address: "?ride=genesis&hall=6", drawOneOf: 60 });

check("somebody who looks at nothing but the way ahead gets to one scene after the other, and has time for each", async (game) => {
  const player = new Player(game);
  await player.start();
  const stands: Record<string, number> = {};
  await player.rideUntil("the third scene", ({ wagon, second }) => {
    if (wagon!.standsAt) stands[wagon!.standsAt] ??= second;
    return Object.keys(stands).length >= 3;
  }, 120);
  const [first, second] = Object.values(stands);
  expect({ stands: Object.keys(stands), hasTime: second! - first! > 5 }).toEqual({ stands: ["scene 3", "scene 5", "scene 7"], hasTime: true });
}, { address: "?ride=genesis", drawOneOf: 60 });
