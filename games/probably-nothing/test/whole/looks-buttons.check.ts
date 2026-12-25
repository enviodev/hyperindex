// On a phone every button of the page is as large as a finger, and all of its words are whole: on the first screen, in the settings and on a card.
import { check } from "./check.ts";
import type { WholeGame } from "./driver.ts";
import { LOOK_LIMITS } from "./look-limits.ts";
import { Player } from "./story.ts";

const { finger } = LOOK_LIMITS;
/** Half a pixel is lost where a size is a share of the window. */
const LOST = 0.5;

async function judgeButtons(game: WholeGame, where: string): Promise<void> {
  const buttons = await game.page.locator("button, a[href], [role=button], [role=switch], [role=slider], input, select").evaluateAll((elements) =>
    elements.filter((element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !element.closest("[inert], [aria-hidden=true]")).map((element) => {
      // A small one inside of a line of its own that is pressed as a whole, such as a label.
      const { x, y, width, height } = (element.closest("label") ?? element).getBoundingClientRect();
      return { name: (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 50) || element.outerHTML.slice(0, 80), x, y, width, height };
    }).filter(({ width, height }) => width > 1 && height > 1));
  game.log(`${where}: ${JSON.stringify(buttons)}`);
  for (const { name, x, y, width, height } of buttons) {
    const middle = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    if (Math.min(width, height) < finger - LOST) await game.found(`On ${where} the button "${name}" is ${Math.round(width)} x ${Math.round(height)} pixels, and a finger needs ${finger}.`, middle);
    if (x < -LOST || x + width > game.size.width + LOST) await game.found(`On ${where} the button "${name}" hangs over the edge of the window.`, middle);
  }
  if (buttons.length === 0) await game.found(`On ${where} there is no button at all.`);
}

check("every button of the page is as large as a finger", async (game) => {
  await game.step(1);
  await judgeButtons(game, "the first screen");
  await game.pressButton(/Settings/);
  await game.step(1);
  await judgeButtons(game, "the settings");
}, { hands: ["touch"], drawOneOf: 100_000 });

check("every button of a card is as large as a finger, and its words are whole", async (game) => {
  await game.pressButton(/START|GO ON|SEE/);
  await game.until("the card", ({ place }) => place === "card", 60);
  await game.step(6);
  await judgeButtons(game, "the front of a card");
  await game.pressButton("Learn more");
  await game.step(1);
  await judgeButtons(game, "the back of a card");
  await game.pressButton("Turn it back");
  const covered = await new Player(game).unreadableOnCard();
  if (covered.length > 0) await game.found(`Something lies on these words of the card: ${covered.join(" ")}`);
}, { save: { cards: ["tin"], showing: { card: "tin", back: { to: "room", beside: null } } }, drawOneOf: 100_000 });
