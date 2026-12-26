// What is chosen on the first screen is what the game starts with, and it changes nothing else of a saved game.
import { afterEach, expect, test, vi } from "vitest";
import { Save } from "../src/save.ts";
import { keepSettings, settingsHere, USUAL } from "../src/settings.ts";
import { SAVE_KEY } from "../src/together/last-time.ts";

afterEach(() => vi.unstubAllGlobals());

test("the first screen and the game read and write the same settings, and nothing broken gets through", () => {
  const drawer = new Map<string, string>([[SAVE_KEY, JSON.stringify({ completed: ["genesis"], heard: ["wake"], unheardOf: 1, music: 7, isStill: "yes", effects: 0.2 })]]);
  vi.stubGlobal("localStorage", { getItem: (key: string) => drawer.get(key) ?? null, setItem: (key: string, value: string) => drawer.set(key, value) });
  const before = settingsHere();
  keepSettings({ voices: 0.4, isStill: true, hasSoftBackground: false });
  const save = new Save();
  save.startAgain();
  const { music, effects, voices, isSilent, quality, isStill, hasSoftBackground, cueCard, completed } = save.data;
  expect({ before, after: settingsHere(), inGame: { music, effects, voices, isSilent, quality, isStill, hasSoftBackground, cueCard }, completed, unheardOf: JSON.parse(drawer.get(SAVE_KEY)!).unheardOf }).toEqual({
    before: { ...USUAL, effects: 0.2 },
    after: { ...USUAL, effects: 0.2, voices: 0.4, isStill: true, hasSoftBackground: false },
    inGame: { ...USUAL, effects: 0.2, voices: 0.4, isStill: true, hasSoftBackground: false },
    completed: [],
    unheardOf: 1,
  });
});
