// "Forget everything" in the settings: on the first screen, and on the television in the room. Afterwards it is as if nobody had ever been here.
import { expect } from "vitest";
import { SAVE_KEY } from "../../src/together/last-time.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Player, savedBefore } from "./story.ts";

/** By hand, for the driver would put one of its own back when the page begins again. */
async function openWithSave(game: WholeGame): Promise<void> {
  await game.page.evaluate(({ key, save }) => localStorage.setItem(key, save), { key: SAVE_KEY, save: JSON.stringify(savedBefore("defi", { cards: ["tin"], toys: ["lost-sock"] })) });
  await game.goTo("");
}
/** The page begins again under the driver's hands, who may or may not get to the end of a press. */
const untilNewPage = (press: () => Promise<void>) => press().catch((error: Error) => {
  if (!error.message.includes("navigation")) throw error;
});
async function whatIsLeft(game: WholeGame) {
  await game.page.getByRole("button", { name: "Turn it on", exact: true }).waitFor();
  const kept = await game.page.evaluate((key) => localStorage.getItem(key), SAVE_KEY);
  await game.goTo("");
  await game.step(1);
  const names = await game.page.getByRole("button").evaluateAll((buttons) => buttons.map((one) => one.getAttribute("aria-label") ?? one.textContent ?? ""));
  await game.pressButton("Settings");
  await game.step(1);
  return { kept, isNew: names.some((name) => name.startsWith("START")) && !names.includes("From the start"), canForget: await game.page.getByRole("button", { name: "Forget everything" }).count() };
}
const NOTHING = { kept: null, isNew: true, canForget: 0 };

check("everything is forgotten from the settings of the first screen, and only after a yes", async (game) => {
  await openWithSave(game);
  await game.step(1);
  await game.pressButton("Settings");
  await game.step(1);
  await game.picture("the settings");
  await game.pressButton("Forget everything");
  await game.step(1);
  await game.picture("it asks");
  await game.pressButton("No, keep it");
  await game.step(1);
  await game.pressButton("Forget everything");
  await untilNewPage(() => game.pressButton("Yes, forget it all"));
  expect(await whatIsLeft(game)).toEqual(NOTHING);
}, { drawOneOf: 60 });

check("everything is forgotten from the television in the room", async (game) => {
  await openWithSave(game);
  const player = new Player(game);
  await player.start();
  await player.until("the room", ({ place, things }) => place === "room" && things.length > 0);
  await player.look(3);
  await game.press("terminal");
  await player.pressDrawn("Settings");
  if (game.hand === "touch") await game.pressButton("Forget everything");
  else await player.pressDrawn("Forget everything");
  await player.look(1);
  await game.picture("it asks");
  const { x, y } = (await game.state()).buttons.find(({ text }) => text === "Yes, forget it all")!;
  await untilNewPage(() => game.tap({ x, y }));
  expect(await whatIsLeft(game)).toEqual(NOTHING);
}, { drawOneOf: 60 });
