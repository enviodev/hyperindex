import { expect } from "vitest";
import { FORKS } from "../../src/collapse/forks.ts";
import { ENVELOPES } from "../../src/story/script.ts";
import { MASK_STOP, WHERE } from "../../src/toys/where.ts";
import { check } from "./check.ts";
import { Player } from "./story.ts";

/** The hall in which the cats are in the way of an envelope. */
const QUEST = ENVELOPES.kitties!.hall;
check("a friend's link to a ride opens that ride, and goes on into the railway", async (game) => {
  const player = new Player(game);
  await player.start();
  const { ride, hall } = await player.look(1);
  await player.rideToTheEnd();
  const home = await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  expect({ ride, isNearTheQuest: hall! >= QUEST - 6 && hall! < QUEST, completed: home.saved.completed }).toEqual({ ride: "kitties", isNearTheQuest: true, completed: [] });
}, { address: "?ride=kitties", drawOneOf: 60 });

check("a friend's link to a day rides that day to its signs, and then the whole ride", async (game) => {
  const player = new Player(game);
  await player.start();
  const signs = await player.until("the signs at the end of the day", ({ things }) => things.some(({ id }) => id === "day-Home"), { seconds: 180, meanwhile: player.goAlong });
  await player.look(3);
  await game.picture("the signs of a day");
  await game.press("day-The whole ride");
  const whole = await player.until("the whole ride of that day", ({ place, ride }) => place === "ride" && ride === "kitties", { seconds: 60 });
  expect({ day: signs.ride, isAtTheStart: whole.hall! <= 1 }).toEqual({ day: "dyor", isAtTheStart: true });
}, { address: "?day=2017-12-05", drawOneOf: 60 });

check("a link to today's box: opened, answered and sent, and then into the railway", async (game) => {
  const player = new Player(game);
  await player.start("Open the box");
  await player.until("the box", ({ things }) => things.some(({ id, isLit }) => id === "today" && isLit));
  await player.look(2);
  await game.press("today");
  await player.until("the answers to choose from", ({ things }) => things.some(({ id }) => /^today-\d/.test(id)));
  await player.until("the end of the box", ({ things }) => things.some(({ id }) => id === "today-tag-0"), {
    seconds: 90,
    meanwhile: async ({ things }) => {
      const answer = things.find(({ id }) => /^today-\d/.test(id));
      if (answer) await game.press(answer.id);
    },
  });
  await player.look(3);
  await game.picture("today's box, opened");
  await player.pressBeside();
  await player.until("the way into the railway", ({ things }) => things.some(({ id, isLit }) => id === "door" && isLit));
  const boxes = await game.page.evaluate(() => (JSON.parse(localStorage.getItem("probably-nothing-2")!) as { boxes: string[] }).boxes);
  await game.press("door");
  await player.until("the room of a new player", ({ place, things }) => place === "room" && things.some(({ id }) => id === "biscuits"), { seconds: 60 });
  expect({ boxes, search: await game.page.evaluate(() => new URLSearchParams(location.search).has("today")) }).toEqual({ boxes: ["2026-12-25"], search: false });
}, { address: "?today", drawOneOf: 60 });

/** So many halls before what the page is about does its link lead to. */
const BEFORE = { fall: 4, toy: 3 };
const PAGES = [["cats", "kitties", FORKS.cats.hall - BEFORE.fall], ["kitten", WHERE.kitten.ride, WHERE.kitten.hall - BEFORE.toy], ["cow", MASK_STOP.ride, MASK_STOP.hall - BEFORE.toy]] as const;
for (const [page, ride, hall] of PAGES) {
  check(`the page of ${page} leads to shortly before it`, async (game) => {
    const player = new Player(game);
    await player.start("Play");
    const { ride: led, hall: at } = await player.look(1);
    expect({ led, isShortlyBefore: at! >= hall && at! <= hall + 1, address: await game.page.evaluate(() => location.pathname) }).toEqual({ led: ride, isShortlyBefore: true, address: "/" });
  }, { address: `${page}.html`, hands: ["mouse"], drawOneOf: 60 });
}
