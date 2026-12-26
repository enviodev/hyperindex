import { expect } from "vitest";
import { FORKS } from "../../src/collapse/forks.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { DARK, ENDINGS } from "./endings.ts";
import { Player } from "./story.ts";

/** Sends the open card to somebody, and tells the link that went off. What a browser does with it then is the browser's. */
async function share(game: WholeGame): Promise<string> {
  await game.page.evaluate(() => {
    const send = async (text: string) => void Object.assign(window, { sent: text });
    Object.defineProperty(navigator, "share", { configurable: true, value: ({ url, text = "" }: ShareData) => send(url ?? text) });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: send } });
  });
  await game.pressButton("Share");
  await game.step(0.5);
  // A computer has no menu for it, and shows the ways there are.
  if (await game.page.getByRole("button", { name: "Copy link" }).count()) {
    await game.pressButton("Copy link");
    await game.step(0.5);
    await game.pressButton("Close");
  }
  await game.step(3);
  const sent = await game.page.evaluate(() => (window as { sent?: string }).sent ?? "nothing");
  return /\S+$/.exec(sent)![0];
}
/** The way that a card ends in, whatever the address of the game is: a page of its own, or a mark behind the only page. */
const cardIn = (link: string) => /(?:\/|#card=)([a-z-]+)(?:\.html)?$/.exec(link)?.[1] ?? link;

for (const card of ["cats", "yams", "twins", "doorman", "robot", "snooze"] as const) {
  const { ride, hall } = FORKS[card];
  const { save, bringDown } = ENDINGS[card];
  check(`the ending ${card}, with its card, its link and the way back`, async (game) => {
    const player = new Player(game);
    const fallen = await bringDown(game, player);
    await player.look(4);
    const link = await share(game);
    const unreadable = await player.unreadableOnCard();
    await game.pressButton("Go back a bit");
    const back = await player.until("the same ride again", ({ place }) => place === "ride", { seconds: 60 });
    const beforeIt = back.hall! <= hall && back.hall! >= hall - 5;
    expect({ card: fallen.card, link: cardIn(link), unreadable, ride: back.ride, isShortlyBefore: beforeIt || back.hall, cards: back.saved.cards }).toEqual({ card, link: card, unreadable: [], ride, isShortlyBefore: true, cards: [card] });
  }, { save, drawOneOf: 60 });
}

check("the ending tin, with its link and from the beginning again", async (game) => {
  const player = new Player(game);
  const fallen = await ENDINGS.tin.bringDown(game, player);
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Start again");
  await game.step(1);
  await game.pressButton("Yes, start again");
  const again = await player.until("the room, with nothing ridden", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, completed: again.saved.completed, cards: again.saved.cards }).toEqual({ card: "tin", link: "tin", unreadable: [], completed: [], cards: ["tin"] });
}, { save: ENDINGS.tin.save, drawOneOf: 60 });

check("the ending rubber, with its card, its link and the way back", async (game) => {
  const player = new Player(game);
  const fallen = await ENDINGS.rubber.bringDown(game, player);
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Go back a bit");
  const back = await player.until("the room again", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: back.saved.cards }).toEqual({ card: "rubber", link: "rubber", unreadable: [], cards: ["rubber"] });
}, { save: ENDINGS.rubber.save, drawOneOf: 60 });

check("the ending words, with its card, its link and the way back to the wall", async (game) => {
  const player = new Player(game);
  const fallen = await ENDINGS.words.bringDown(game, player);
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Go back a bit");
  const back = await player.until("the dark room again", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: back.saved.cards }).toEqual({ card: "words", link: "words", unreadable: [], cards: ["words"] });
}, { save: DARK, drawOneOf: 60 });

check("the dark room without typing any words, and out of its door", async (game) => {
  const player = new Player(game);
  await player.start();
  const ride = await player.leaveRoom();
  expect({ ride: ride.ride, cards: ride.saved.cards }).toEqual({ ride: "locks", cards: [] });
}, { save: DARK, drawOneOf: 60 });

check("the good ending, from the last morning to the card and home", async (game) => {
  const player = new Player(game);
  const fallen = await ENDINGS["stayed-up"].bringDown(game, player);
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Back to the room");
  const home = await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: home.saved.cards, finished: home.saved.finished }).toEqual({ card: "stayed-up", link: "stayed-up", unreadable: [], cards: ["stayed-up"], finished: true });
}, { save: ENDINGS["stayed-up"].save, drawOneOf: 60 });
