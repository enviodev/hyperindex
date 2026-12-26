import { expect } from "vitest";
import { check } from "./check.ts";
import { Player } from "./story.ts";

check("from the first screen through the first call to the tin's card and back into the room", async (game) => {
  const player = new Player(game);
  await game.picture("first screen");
  await game.pressButton(/START/);
  await game.until("the telephone to be picked up", ({ place, things }) => place === "room" && things.some(({ id, isLit }) => id === "phone" && isLit), 60);
  await game.press("phone");
  await game.until("the Helpline asking for the twelve words", ({ said }) => said.some(({ who, text }) => who === "helpline" && text.includes("twelve secret words")), 30);
  await game.until("a warning about it", ({ said }) => said.some(({ who, text }) => who === "gm9" && text.includes("Never tell anybody")), 30);
  const room = await game.until("the way to the train", ({ saying, things }) => saying === null && things.some(({ id, isLit }) => id === "door" && isLit), 30);
  await game.picture("room");
  await game.drag("biscuits");
  await game.until("a word about the first go at the tin", ({ said }) => said.some(({ text }) => text.includes("Don't move the tin")));
  await game.step(2);
  await game.drag("biscuits");
  const fallen = await game.until("the card of the tin", ({ place }) => place === "card", 30);
  await game.step(6);
  await game.picture("card");
  const covered = await player.unreadableOnCard();
  await game.pressButton(/Go back a bit/);
  const again = await game.until("the room again", ({ place }) => place === "room", 40);
  await game.until("a word about the card", ({ said }) => said.some(({ text }) => text.includes("on the string")), 40);
  await game.picture("room again");
  expect({ cardsBefore: room.saved.cards, card: fallen.card, covered, cardsAfter: again.saved.cards }).toEqual({ cardsBefore: [], card: "tin", covered: [], cardsAfter: ["tin"] });
});
