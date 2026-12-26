import { expect } from "vitest";
import { FORKS } from "../../src/collapse/forks.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import type { Spot } from "./probe.ts";
import { Player, type RideId, savedAtHall, savedBefore } from "./story.ts";

/** What brings each ride down. */
const ON_THE_WAY: readonly { card: "cats" | "yams" | "twins" | "doorman" | "robot" | "snooze"; thing: string; to?: string }[] = [
  { card: "cats", thing: "bigger" },
  { card: "yams", thing: "free-yams" },
  { card: "twins", thing: "same-hamster" },
  { card: "doorman", thing: "not-today" },
  { card: "robot", thing: "own-key", to: "robot-hook" },
  { card: "snooze", thing: "five-more-minutes" },
];

/** Metres from which a press counts, as in src/play/hands.ts: the wagon slows down for it. From farther away a thing can only be seen. */
const PRESSED_FROM = 10;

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

for (const { card, thing, to } of ON_THE_WAY) {
  const { ride, hall } = FORKS[card];
  check(`the ending ${card}, with its card, its link and the way back`, async (game) => {
    const player = new Player(game);
    await player.start();
    let triedAt = -Infinity;
    let hasSeenIt = false;
    const fallen = await player.until(`the card "${card}", by using "${thing}" twice`, ({ place }) => place === "card", {
      seconds: 150,
      meanwhile: async (seen) => {
        // In an upright window it is soon out of the picture, and the head goes after it.
        const tempting = seen.things.find(({ id, isInPicture }) => id === thing && (isInPicture || hasSeenIt));
        hasSeenIt ||= tempting !== undefined;
        if (!tempting || tempting.metres > PRESSED_FROM || seen.second - triedAt < 0.8 || (to && !tempting.goesTo.some(({ id }) => id === to))) return;
        if (game.hand === "mouse" && seen.pointedAt !== thing) return game.move(tempting);
        await player.use(tempting, to);
        triedAt = (await game.state()).second;
      },
    });
    await player.look(4);
    const link = await share(game);
    const unreadable = await player.unreadableOnCard();
    await game.pressButton("Go back a bit");
    const back = await player.until("the same ride again", ({ place }) => place === "ride", { seconds: 60 });
    const beforeIt = back.hall! <= hall && back.hall! >= hall - 5;
    expect({ card: fallen.card, link: cardIn(link), unreadable, ride: back.ride, isShortlyBefore: beforeIt || back.hall, cards: back.saved.cards }).toEqual({ card, link: card, unreadable: [], ride, isShortlyBefore: true, cards: [card] });
  }, { save: savedAtHall(ride, hall), drawOneOf: 60 });
}

check("the ending tin, with its link and from the beginning again", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.until("the room with the tin in it", ({ place, things }) => place === "room" && things.some(({ id }) => id === "biscuits"));
  await player.look(3);
  await game.drag("biscuits");
  await player.look(8);
  await game.drag("biscuits");
  const fallen = await player.until("the card of the tin", ({ place }) => place === "card");
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Start again");
  await game.step(1);
  await game.pressButton("Yes, start again");
  const again = await player.until("the room, with nothing ridden", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, completed: again.saved.completed, cards: again.saved.cards }).toEqual({ card: "tin", link: "tin", unreadable: [], completed: [], cards: ["tin"] });
}, { save: savedBefore("dao"), drawOneOf: 60 });

check("the ending rubber, with its card, its link and the way back", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.until("the room with the rubber in it", ({ place, things }) => place === "room" && things.some(({ id }) => id === "rubber"));
  await player.look(3);
  /** To and fro over the notebook, wherever that is as the head turns, until somebody says something or it all goes. */
  const rub = async () => {
    await game.takeHold("rubber");
    game.log("rubs in the notebook");
    const { said } = await game.state();
    const over = async (away: Spot) => {
      const rubber = (await game.state()).things.find(({ id }) => id === "rubber");
      const page = rubber?.goesTo[0];
      if (page) await game.move({ x: page.x + away.x, y: page.y + away.y }, true);
      await game.step(0.1);
    };
    for (let i = 0; i < 80; i++) {
      const now = await game.state();
      if (now.place !== "room" || now.said.length > said.length) break;
      await over({ x: Math.sin(i * 1.1) * game.size.width * 0.05, y: Math.cos(i * 0.7) * game.size.height * 0.012 });
    }
    // Whatever is let go in the middle of a stroke flies across the room.
    for (let i = 0; i < 8; i++) await over({ x: 0, y: 0 });
    await game.up();
    const after = await player.look(1);
    if (after.place === "room" && !after.isFalling && after.said.length === said.length) await game.found("Somebody rubs to and fro on the open notebook for eight seconds, and nothing is rubbed out.");
  };
  await rub();
  await player.look(8);
  await rub();
  const fallen = await player.until("the card of the rubber", ({ place }) => place === "card");
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Go back a bit");
  const back = await player.until("the room again", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: back.saved.cards }).toEqual({ card: "rubber", link: "rubber", unreadable: [], cards: ["rubber"] });
}, { save: savedBefore("kitties"), drawOneOf: 60 });

/** In the dark, by what is lit, up to the television that asks for the twelve words. */
const DARK = { save: savedBefore("locks", { answered: savedAnswers("locks") }), drawOneOf: 60 };
function savedAnswers(ride: RideId): string[] {
  return (savedBefore(ride) as { completed: string[] }).completed;
}

check("the ending words, with its card, its link and the way back to the wall", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.until("the television that asks for the words", ({ said }) => said.some(({ text }) => /secret words|twelve words/i.test(text)), { seconds: 400, meanwhile: player.doWhatIsLitNow });
  await player.until("somebody who has said what there is to choose", ({ saying }) => saying === null, { seconds: 60 });
  await game.press("terminal");
  await player.pressDrawn("Type them in");
  const fallen = await player.until("the card of the words", ({ place }) => place === "card", { seconds: 90 });
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Go back a bit");
  const back = await player.until("the dark room again", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: back.saved.cards }).toEqual({ card: "words", link: "words", unreadable: [], cards: ["words"] });
}, DARK);

check("the dark room without typing any words, and out of its door", async (game) => {
  const player = new Player(game);
  await player.start();
  const ride = await player.leaveRoom();
  expect({ ride: ride.ride, cards: ride.saved.cards }).toEqual({ ride: "locks", cards: [] });
}, DARK);

check("the good ending, from the last morning to the card and home", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.leaveRoom();
  const end = await player.rideToTheEnd();
  const fallen = end.place === "card" ? end : await player.until("the good card", ({ place }) => place === "card", { seconds: 60 });
  await player.look(4);
  const link = await share(game);
  const unreadable = await player.unreadableOnCard();
  await game.pressButton("Back to the room");
  const home = await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  expect({ card: fallen.card, link: cardIn(link), unreadable, cards: home.saved.cards, finished: home.saved.finished }).toEqual({ card: "stayed-up", link: "stayed-up", unreadable: [], cards: ["stayed-up"], finished: true });
}, { save: savedBefore("morning"), drawOneOf: 60 });
