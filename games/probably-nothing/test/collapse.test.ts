import { beforeEach, expect, test, vi } from "vitest";
import { Save } from "../src/save.ts";

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) });
});

test("a card that nobody has answered is still there after the page is loaded again", () => {
  const save = new Save();
  const showing = { card: "cats", back: { to: "ride", ride: "kitties", hall: 22 } } as const;
  Object.assign(save.data, { cards: ["cats"], showing });
  save.write();
  expect(new Save().data).toEqual({ ...save.data, cards: ["cats"], showing });
});

test("starting again forgets the story, and keeps the cards and everything that the score is made of", () => {
  const save = new Save();
  const before = structuredClone(save.data);
  const kept = { cards: ["tin" as const, "words" as const], stamps: ["defi"], hasAsked: true, byHand: ["dao-lever"], keepsakes: ["dao"], music: 0.1 };
  Object.assign(save.data, { ...kept, completed: ["genesis", "dao"], answered: ["dao"], heard: ["wake", "first-card", "back-up"], finished: true, showing: { card: "tin", back: { to: "room", beside: "tin" } } });
  save.startAgain();
  expect([save.data, new Save().data]).toEqual([1, 2].map(() => ({ ...before, ...kept, heard: ["first-card", "back-up"] })));
});
