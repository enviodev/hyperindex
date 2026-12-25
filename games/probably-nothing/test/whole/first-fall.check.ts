import { expect } from "vitest";
import { check } from "./check.ts";
import { Player } from "./story.ts";

check("from the first screen to the tin's card and back into the room", async (game) => {
  await game.picture("first screen");
  await game.pressButton(/START/);
  const room = await game.until("the room with the tin lit", ({ place, things }) => place === "room" && things.some(({ id, isLit }) => id === "biscuits" && isLit), 40);
  await game.until("somebody talking about the tin", ({ said }) => said.length > 0);
  await game.step(2);
  await game.picture("room");
  await game.drag("biscuits");
  await game.until("a word about the first go at the tin", ({ said }) => said.some(({ text }) => text.includes("I felt that")));
  await game.step(2);
  await game.drag("biscuits");
  const fallen = await game.until("the card of the tin", ({ place }) => place === "card", 30);
  await game.step(6);
  await game.picture("card");
  const covered = await new Player(game).unreadableOnCard();
  await game.pressButton(/Go back a bit/);
  const again = await game.until("the room again", ({ place }) => place === "room", 40);
  await game.until("a word about the card", ({ said }) => said.some(({ text }) => text.includes("That's your card")));
  await game.picture("room again");
  expect({ cardsBefore: room.saved.cards, card: fallen.card, covered, cardsAfter: again.saved.cards }).toEqual({ cardsBefore: [], card: "tin", covered: [], cardsAfter: ["tin"] });
});
