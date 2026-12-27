// The wagon goes where somebody looks: on, up to a thing, and back. Nobody has to find a lever.
import { expect } from "vitest";
import { DUCK_WORDS } from "../../src/story/duck-words.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Player } from "./story.ts";

/** Turns the head by about so many degrees, left if more than nothing, as a mouse at the edge does, or a finger that swipes. */
async function turnTo(game: WholeGame, degrees: number): Promise<void> {
  const { width, height } = game.size;
  for (let tries = 0; tries < 120; tries++) {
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
  // Far enough from where it began for there to be something behind.
  const rolling = await player.rideUntil("the wagon rolling", ({ wagon, hall }) => wagon!.speed > 2 && hall! >= 8);
  await turnTo(game, 70);
  const aside = await player.look(4);
  await game.picture("aside");
  await turnTo(game, 172);
  const behind = await player.look(3);
  await game.picture("behind");
  await turnTo(game, 0);
  const again = await player.until("the wagon rolling on again", ({ wagon }) => wagon!.speed > 1, { seconds: 15 });
  expect({ rolling: rolling.wagon!.speed > 2, aside: aside.wagon!.speed, isBack: behind.wagon!.speed < -0.5, again: again.wagon!.speed > 1 }).toEqual({ rolling: true, aside: 0, isBack: true, again: true });
}, { address: "?ride=peg&hall=7", drawOneOf: 60 });

check("somebody who looks at nothing but the way ahead gets to one scene after the other, and has time for each", async (game) => {
  const player = new Player(game);
  await player.start();
  const stands: Record<string, number> = {};
  await player.rideUntil("the third scene", ({ wagon, second }) => {
    if (wagon!.standsAt) stands[wagon!.standsAt] ??= second;
    return Object.keys(stands).length >= 3;
  }, 120);
  const [first, second] = Object.values(stands);
  expect({ stands: Object.keys(stands), hasTime: second! - first! > 5 }).toEqual({ stands: ["scene 2", "scene 4", "scene 6"], hasTime: true });
}, { address: "?ride=genesis", drawOneOf: 60 });

check("whoever turns round before the wagon has left sees where they came in, and not the dark", async (game) => {
  const player = new Player(game);
  await player.start();
  const dark: Record<string, boolean> = {};
  for (const [where, degrees] of [["aside", 90], ["behind", 172]] as const) {
    await turnTo(game, degrees);
    await game.step(0.5);
    await game.picture(where);
    const png = (await game.page.screenshot()).toString("base64");
    const share = await game.page.evaluate(async (png) => {
      const picture = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const context = new OffscreenCanvas(64, 64).getContext("2d")!;
      context.drawImage(picture, 0, 0, 64, 64);
      const { data } = context.getImageData(0, 0, 64, 64);
      return Array.from({ length: 64 * 64 }, (_, i) => data[i * 4]! + data[i * 4 + 1]! + data[i * 4 + 2]!).filter((light) => light < 45).length / (64 * 64);
    }, png);
    game.log(`${where}: ${Math.round(share * 100)} % is black`);
    dark[where] = share > 0.1;
  }
  expect(dark).toEqual({ aside: false, behind: false });
}, { address: "?ride=genesis", drawOneOf: 60 });

check("whoever touches a duck beside the line is told who it is", async (game) => {
  const player = new Player(game);
  await player.start();
  const isNear = ({ id, isInPicture }: { id: string; isInPicture: boolean }) => /^duck-\d+$/.test(id) && isInPicture;
  const { things } = await player.rideUntil("a duck beside the line", ({ things }) => things.some(isNear));
  await game.press(things.find(isNear)!.id);
  await game.picture("the duck");
  const words = Object.values(DUCK_WORDS).map(([, text]) => text);
  await player.until("what the duck is", ({ said }) => said.some(({ text }) => words.includes(text)), { seconds: 15 });
}, { address: "?ride=genesis&hall=3", drawOneOf: 60 });
