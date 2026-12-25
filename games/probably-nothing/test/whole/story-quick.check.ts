// The quick set: `pnpm test:whole story-quick`. Everything in it is over in five minutes on a quiet machine.
import { expect, inject, test } from "vitest";
import { CHAPTERS } from "../../shared/chapters.ts";
import { FORKS } from "../../src/collapse/forks.ts";
import { MASK_IDS, WHERE } from "../../src/toys/where.ts";
import { check } from "./check.ts";
import { Player, savedBefore } from "./story.ts";

const PAGES = [...Object.keys(FORKS), ...Object.keys(WHERE), ...MASK_IDS.filter((id) => !(id in WHERE)), "today", "machine"];

test("every card, toy and mask has a page of its own, with a picture that is there", async () => {
  const origin = inject("origin");
  const wrong = await Promise.all(PAGES.map(async (page) => {
    const html = await (await fetch(new URL(`${page}.html`, origin))).text();
    const told = (property: string) => new RegExp(`<meta property="${property}" content="([^"]*)">`).exec(html)?.[1] ?? "";
    const picture = await fetch(new URL(told("og:image"), origin));
    const isRight = told("og:title") !== "" && told("og:description") !== "" && picture.ok && Number(picture.headers.get("content-type")?.startsWith("image/"));
    // The cover is for whatever hasn't a drawing of its own.
    return isRight && (page === "machine" || told("og:image").includes(page)) ? [] : [`${page}: "${told("og:title")}", ${told("og:image")} (${picture.status})`];
  }));
  expect({ pages: PAGES.length, wrong: wrong.flat() }).toEqual({ pages: PAGES.length, wrong: [] });
});

/** What stands on the first screen, by what was in the link. */
const DOORS: readonly { address: string; button: string; about: RegExp }[] = [
  { address: "", button: "START", about: /toy train through real history/ },
  { address: "cats.html", button: "START", about: /Your friend's railway fell down/ },
  { address: "#card=tin", button: "START", about: /Your friend's railway fell down/ },
  { address: "sock.html", button: "START", about: /One short ride/ },
  { address: "?ride=kitties", button: "START", about: /One short ride/ },
  { address: "?day=2017-12-05", button: "START", about: /5 December 2017/ },
  { address: "?today", button: "OPEN!", about: /Today's box/ },
  // These would give the end of the story away, so they lead to the beginning.
  { address: "?ride=locks", button: "START", about: /toy train through real history/ },
  { address: "?ride=nowhere", button: "START", about: /toy train through real history/ },
];

check("every link opens the first screen that belongs to it, and its settings stay", async (game) => {
  const wrong: string[] = [];
  for (const { address, button, about } of DOORS) {
    await game.goTo(address);
    const names = await game.page.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent ?? ""));
    if (!names.some((name) => name.startsWith(button) && about.test(name))) wrong.push(`"${address}" shows ${names.join(" | ")}`);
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
  const link = page.getByRole("link", { name: /railway behind this/ });
  expect({ asks: /kitten/i.test(question), leads: await link.getAttribute("href"), isOpen: await page.locator("#way.waits").count() }).toEqual({ asks: true, leads: "./", isOpen: 0 });
}, { address: "machine.html", hands: ["mouse"], size: { width: 320, height: 180 }, pictureSeconds: 0.1 });

check("a short visit: a quest done, the brake, and the first words", async (game) => {
  const player = new Player(game);
  await player.start();
  await player.until("the wagon standing at the blocks", ({ wagon }) => wagon?.quest === "genesis-blocks", { seconds: 60 });
  const done = await player.until("the block in its hole and the wagon going on", ({ wagon }) => wagon?.quest === null && wagon.speed > 1, { seconds: 60, meanwhile: player.goAlong });
  await game.drag("brake");
  const standing = await player.until("the brake on", ({ wagon }) => wagon!.isBraked);
  expect({ byHand: done.saved.byHand, completed: done.saved.completed, isBraked: standing.wagon!.isBraked }).toEqual({ byHand: ["genesis-blocks"], completed: [], isBraked: true });
}, { address: "?ride=genesis&hall=8", drawOneOf: 60 });
