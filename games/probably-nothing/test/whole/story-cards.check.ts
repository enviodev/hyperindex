// The buttons of a card, each pressed, also where a browser refuses, and who arrives by the link to one.
import { expect } from "vitest";
import { LINKS } from "../../src/cards/words.ts";
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { Player } from "./story.ts";

const TIN = { save: { cards: ["tin"], showing: { card: "tin", back: { to: "room", beside: null } } }, drawOneOf: 60 };
/** The names of the buttons and links that can be pressed now. */
const names = (game: WholeGame) => game.page.locator(".card-buttons button, .card-buttons a").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? one.textContent));
const pressed = async (game: WholeGame, name: string | RegExp) => {
  await game.pressButton(name);
  await game.step(0.6);
  return names(game);
};
/** Where a link leads. Nobody is there: what goes to another host is answered here. */
async function openedBy(game: WholeGame, name: RegExp): Promise<string> {
  const context = game.page.context();
  const home = new URL(game.page.url()).origin;
  await context.route((url) => url.origin !== home, (route) => route.fulfill({ contentType: "text/html", body: "" }));
  const opens = context.waitForEvent("page");
  const box = (await game.page.getByRole("link", { name }).boundingBox())!;
  await game.tap({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
  const tab = await opens;
  await tab.waitForURL(/^https/);
  const url = tab.url();
  await tab.close();
  await game.step(0.3);
  return url;
}

check("every button of a card does what it says", async (game) => {
  await game.page.evaluate(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void Object.assign(window, { sent: text }) } });
  });
  const player = new Player(game);
  await player.start();
  await player.cardInFront();
  const front = await names(game);
  const back = await pressed(game, "Learn more");
  const readMore = await openedBy(game, /^Read more/);
  await pressed(game, "Turn it back");
  const choices = await pressed(game, "Share");
  const post = new URL(await openedBy(game, /^Post on X/));
  const copied = await pressed(game, "Copy link");
  const link = await game.page.evaluate(() => (window as { sent?: string }).sent);
  const downloads = game.page.waitForEvent("download");
  await game.pressButton("Save picture");
  const picture = (await downloads).suggestedFilename();
  await game.step(3);
  await pressed(game, "Close");
  const question = await pressed(game, "Start again");
  const answered = await pressed(game, "No");
  await game.pressButton("Go back a bit");
  const { saved } = await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  expect({ front, back, readMore, choices, post: [post.origin + post.pathname, post.searchParams.get("url") === link], copied, linkLeadsTo: /([a-z-]+)(?:\.html)?$/.exec(link ?? "")?.[1], picture, question, answered, cards: saved.cards }).toEqual({
    front: ["Share", "Learn more", "Go back a bit", "Start again"],
    back: [`Read more: ${LINKS.tin.learnMore!.text}`, "Turn it back", "Go back a bit"],
    readMore: LINKS.tin.learnMore!.url,
    choices: ["Post on X", "Close", "Copy link", "Save picture"],
    post: ["https://x.com/intent/tweet", true],
    copied: ["Post on X", "Close", "Copied", "Save picture"],
    linkLeadsTo: "tin",
    picture: expect.stringMatching(/tin.*\.jpg$/),
    question: ["Yes, start again", "No"],
    answered: front,
    cards: ["tin"],
  });
}, TIN);

check("a card where the browser won't copy holds up the link instead", async (game) => {
  await game.page.evaluate(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new DOMException("No", "NotAllowedError")) } });
    document.execCommand = () => false;
  });
  const player = new Player(game);
  await player.start();
  await player.cardInFront();
  await pressed(game, "Share");
  await pressed(game, "Copy link");
  const heldUp = await game.page.locator(".paper-note input").inputValue();
  await game.picture("the link held up");
  await game.page.keyboard.press("Escape");
  await game.step(0.5);
  expect({ isALink: /^http.*tin(?:\.html)?$/.test(heldUp), after: await names(game) }).toEqual({ isALink: true, after: ["Post on X", "Close", "Copy link", "Save picture"] });
}, TIN);

check("a card with nothing but keys: turned, asked and left, and the game hears none of it", async (game) => {
  const { keyboard } = game.page;
  const player = new Player(game);
  await player.start();
  await player.cardInFront();
  const press = async (...keys: string[]) => {
    for (const key of keys) await keyboard.press(key);
    await game.step(0.7);
    return game.page.evaluate(() => document.activeElement?.textContent ?? "");
  };
  const first = await press("Tab");
  const back = await press("Tab", "Enter");
  const front = await press("Escape");
  const question = await press("Tab", "Tab", "Enter");
  const answered = await press("Escape");
  const { place } = await game.state();
  await press("Tab", "Tab", "Enter");
  const home = await player.until("the room", ({ place }) => place === "room", { seconds: 60 });
  expect({ first, back, front, question, answered, place, home: home.place }).toEqual({ first: "Share", back: LINKS.tin.picture.title.join(" "), front: "Learn more", question: "No", answered: "Share", place: "card", home: "room" });
}, { ...TIN, hands: ["mouse"] });

check("somebody who opens the link to a card sees the card, can turn it, and plays from there", async (game) => {
  const { page } = game;
  const title = await page.locator("#card-title").innerText();
  const front = await names(game);
  const picture = await page.locator(".card-picture").evaluate((img: HTMLImageElement) => ({ isThere: img.naturalWidth > 1000, isTold: img.alt.length > 20 }));
  await game.picture("a shared card");
  const back = await pressed(game, "Learn more");
  await pressed(game, "Turn it back");
  const player = new Player(game);
  const { place } = await player.start("Play");
  await game.step(1);
  expect({ title, front, picture, back, place, cardsLeft: await page.locator(".card-page, #card-before-scripts").count() }).toEqual({
    title: LINKS.cats.picture.title.join(" "), front: ["Play", "Learn more"], picture: { isThere: true, isTold: true },
    back: ["Play", `Read more: ${LINKS.cats.learnMore!.text}`, "Turn it back"], place: "ride", cardsLeft: 0,
  });
}, { address: "cats.html", drawOneOf: 60 });

check("a shared card whose game can't be fetched says so, and plays once it can", async (game) => {
  const { page } = game;
  const isTheGame = /\/assets\/game[^/]*\.js/;
  await page.route(isTheGame, (route) => route.abort());
  await game.pressButton("Play");
  for (let waited = 0; waited < 20 && (await page.getByRole("button", { name: "Try again" }).count()) === 0; waited++) await game.step(0.5);
  const failed = await names(game);
  await page.unroute(isTheGame);
  // What didn't come is what this check is about.
  game.findings.length = 0;
  const { place } = await new Player(game).start("Try again");
  expect({ failed, place }).toEqual({ failed: ["Try again", "Learn more"], place: "ride" });
}, { address: "cats.html", hands: ["mouse"], drawOneOf: 60 });
