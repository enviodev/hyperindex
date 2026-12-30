// The endings hang over the stove in the order in which they happened, and the good one last.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CardString } from "../src/cabin/card-string.ts";
import { CARDS } from "../src/collapse/cards.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("the years on the string go up, then come those that never happened, and then the good ending", async () => {
  const { hanging } = await CardString.load([]);
  expect(hanging.map(({ id }) => CARDS.find((card) => card.id === id)!.year)).toEqual(["2010", "2016", "2017", "2017", "2022", "2025", "2026", "-", "-", ""]);
});
