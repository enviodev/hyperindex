// Whatever is left in the browser from another time, the game opens and is played: half a save, one of a newer game, or one that somebody has written into.
import { expect } from "vitest";
import { check } from "./check.ts";
import { Player, savedBefore } from "./story.ts";

const KEY = "probably-nothing-2";
const GOOD = savedBefore("defi", { cards: ["tin"] });
const BROKEN: Record<string, string> = {
  "nothing in it": "",
  "half of one": JSON.stringify(GOOD).slice(0, 90),
  "a word": "hello",
  "null": "null",
  "a list": "[1,2,3]",
  "every field of another kind": JSON.stringify(Object.fromEntries(Object.keys(GOOD).map((field) => [field, 7]))),
  "rides and cards that never were": JSON.stringify({ ...GOOD, completed: ["genesis", "nowhere"], answered: [null, 3], cards: ["moon"] }),
  "a card that never was, in front": JSON.stringify({ ...GOOD, showing: { card: "moon", back: { to: "room", beside: null } } }),
  "on the way to nowhere": JSON.stringify({ ...GOOD, onTheWay: { to: "ride", ride: "nowhere", hall: -4 } }),
  "settings that are no settings": JSON.stringify({ ...GOOD, voices: "loud", isStill: 3 }),
};

check("whatever is left in the browser, the first screen comes and the game begins", async (game) => {
  const stuck: string[] = [];
  for (const [what, saved] of Object.entries(BROKEN)) {
    await game.page.evaluate(({ KEY, saved }) => localStorage.setItem(KEY, saved), { KEY, saved });
    await game.goTo("");
    const before = game.findings.length;
    game.log(`the save is ${what}: ${saved}`);
    await new Player(game).start().then(({ place }) => place === "room" || place === "ride" || stuck.push(`${what}: it is at ${place}`), (error: Error) => stuck.push(`${what}: ${error.message}`));
    for (const finding of game.findings.slice(before)) finding.wrong = `With a save that is ${what}: ${finding.wrong}`;
    // What breaks in there breaks in every one of them.
    if (stuck.length > 0) break;
  }
  expect(stuck).toEqual([]);
}, { hands: ["mouse"], size: { width: 640, height: 360 }, drawOneOf: 100_000 });
