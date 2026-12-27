// The quick set: `pnpm test:whole story-quick`. Everything in it is over in five minutes on a quiet machine.
import { expect, inject, test } from "vitest";
import { CHAPTERS } from "../../shared/chapters.ts";
import { LINK_IDS } from "../../src/cards/words.ts";
import { DESKTOP, ENTRANCES } from "../../src/story/desktop-words.ts";
import { check, isInShare } from "./check.ts";
import { Player, savedBefore } from "./story.ts";

const PAGES = LINK_IDS.map((id) => (id === "front" ? "index" : id));

test.runIf(isInShare())("everything that has a link has a page of its own, with a picture that is there", async () => {
  const origin = inject("origin");
  const wrong = await Promise.all(PAGES.map(async (page) => {
    const html = await (await fetch(new URL(`${page}.html`, origin))).text();
    const told = (property: string) => new RegExp(`<meta property="${property}" content="([^"]*)">`).exec(html)?.[1] ?? "";
    const picture = await fetch(new URL(told("og:image"), origin));
    const isRight = told("og:title") !== "" && told("og:description") !== "" && picture.ok && Number(picture.headers.get("content-type")?.startsWith("image/"));
    return isRight && told("og:image").includes(`cards/${page === "index" ? "front" : page}.jpg`) ? [] : [`${page}: "${told("og:title")}", ${told("og:image")} (${picture.status})`];
  }));
  expect({ pages: PAGES.length, wrong: wrong.flat() }).toEqual({ pages: PAGES.length, wrong: [] });
});

/** What stands on the first screen, by what was in the link. */
const DOORS: readonly { address: string; button: string; about: string }[] = [
  { address: "", button: "START", about: DESKTOP.about },
  { address: "cats.html", button: "Play", about: "" },
  { address: "#card=tin", button: "Play", about: "" },
  { address: "pizza.html", button: "Play", about: "" },
  { address: "?ride=kitties", button: "START", about: ENTRANCES.ride.about },
  { address: "?day=2017-12-05", button: "START", about: "5 December 2017" },
  { address: "?today", button: "Open the box", about: "" },
  // These would give the end of the story away, so they lead to the beginning.
  { address: "sock.html", button: "START", about: DESKTOP.about },
  { address: "?ride=locks", button: "START", about: DESKTOP.about },
  { address: "?ride=nowhere", button: "START", about: DESKTOP.about },
];

check("every link opens the first screen that belongs to it, and its settings stay", async (game) => {
  const wrong: string[] = [];
  for (const { address, button, about } of DOORS) {
    await game.goTo(address);
    const names = await game.page.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent ?? ""));
    if (!names.some((name) => name.startsWith(button) && name.includes(about))) wrong.push(`"${address}" shows ${names.join(" | ")}`);
  }
  await game.goTo("");
  await game.pressButton("Settings");
  await game.pressButton("Voices: off");
  await game.pressButton("Less movement: Yes");
  await game.picture("settings on the first screen");
  await game.pressButton("Back");
  await game.goTo("");
  await game.pressButton("Settings");
  const isOn = await game.page.getByRole("button", { name: "Less movement: Yes" }).getAttribute("aria-pressed");
  const kept = await game.page.evaluate(() => {
    const { voices, isStill } = JSON.parse(localStorage.getItem("probably-nothing-2")!);
    return { voices, isStill };
  });
  expect({ wrong, isOn, kept }).toEqual({ wrong: [], isOn: "true", kept: { voices: 0, isStill: true } });
});

check("from the start asks before it takes the rides away", async (game) => {
  const completed = () => game.page.evaluate(() => (JSON.parse(localStorage.getItem("probably-nothing-2")!) as { completed: string[] }).completed.length);
  await game.pressButton("From the start");
  await game.pressButton("No, go back");
  expect({ isStillThere: await completed(), button: await game.page.getByRole("button", { name: /^GO ON/ }).count() }).toEqual({ isStillThere: 3, button: 1 });
}, { save: savedBefore("defi") });

check("the wooden machine in somebody else's page is played with the keys, and leads into the railway", async (game) => {
  const { page } = game;
  await page.locator("#machine").focus();
  await game.step(2);
  const spoken = () => page.locator("#spoken").innerText();
  const question = await spoken();
  const { contract, event, measure } = CHAPTERS.find(({ id }) => id === "kitties")!.question!.answer;
  for (const place of [contract, event, measure]) {
    await page.keyboard.press(String(place + 1));
    await game.step(1.5);
  }
  for (let waited = 0; waited < 60 && (await page.locator("#way.waits").count()); waited++) await game.step(1);
  const link = page.getByRole("link", { name: /./ }).and(page.locator("#way"));
  expect({ asks: /kitten/i.test(question), leads: await link.getAttribute("href"), isOpen: await page.locator("#way.waits").count() }).toEqual({ asks: true, leads: "./", isOpen: 0 });
}, { address: "machine.html", hands: ["mouse"], size: { width: 320, height: 180 }, pictureSeconds: 0.1 });

check("a short visit: a quest done, a look at the wagon, and the first words", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.rideUntil("the wagon standing at the blocks", ({ wagon }) => wagon?.quest === "genesis-blocks" && wagon.standsAt?.startsWith("job") === true);
  await game.picture("the wagon at the blocks");
  // Far from the middle, where the view turns most under a finger.
  await game.press("whistle");
  const done = await player.until("the block in its hole and the wagon going on", ({ wagon }) => wagon?.quest === null && wagon.speed > 1, { seconds: 60, meanwhile: player.goAlong });
  if (game.hand === "mouse") await game.move({ x: game.size.width / 2, y: game.size.height * 0.85 });
  else await game.down({ x: game.size.width / 2, y: game.size.height * 0.4 });
  const standing = await player.until("the wagon standing", ({ wagon }) => wagon!.speed === 0, { seconds: 3 });
  expect({ byHand: done.saved.byHand, completed: done.saved.completed, hasSettings: standing.wagon!.isPaused }).toEqual({ byHand: ["genesis-blocks"], completed: [], hasSettings: false });
}, { address: "?ride=genesis&hall=8", drawOneOf: 60 });
