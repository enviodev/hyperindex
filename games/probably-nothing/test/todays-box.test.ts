import { beforeEach, expect, test, vi } from "vitest";
import { Save } from "../src/save.ts";
import { isForToday, linkToToday } from "../src/together/todays-link.ts";
import { isOver, type Marks, textFor } from "../src/together/todays-result.ts";

const KEY = "probably-nothing-2";
beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) });
});

test("what is sent along says how it went, in signs and in words, and nothing about the question", () => {
  const all: Marks[] = [[], [false], [false, false], [true], [false, true], [false, false, true], [false, false, false]];
  expect(all.map((marks) => (isOver(marks) ? textFor("2026-12-25", marks) : "not over"))).toEqual([
    "not over",
    "not over",
    "not over",
    "Today's box, 25 December: ✓ First go!",
    "Today's box, 25 December: ✗ ✓ Second go.",
    "Today's box, 25 December: ✗ ✗ ✓ Third go. Phew.",
    "Today's box, 25 December: ✗ ✗ ✗ The box won.",
  ]);
});

test("the link leads to today's box, wherever the game is", () => {
  const links = [linkToToday("https://envio.dev/probably-nothing/", true), linkToToday("http://localhost:5199/?skip#x", false)];
  expect([links, links.map((link) => isForToday(new URL(link).search, new URL(link).pathname)), isForToday("?day=2021-05-12", "/probably-nothing/tin")]).toEqual([["https://envio.dev/probably-nothing/today", "http://localhost:5199/?today"], [true, true], false]);
});

test("boxes are kept when somebody starts again, tabs add theirs up, and a box that makes no sense is left out", () => {
  const [one, other] = [new Save(), new Save()];
  Object.assign(one.data, { completed: ["genesis"], boxes: ["2026-12-20"], box: { day: "2026-12-20", tries: [2, 0] } });
  one.write();
  one.startAgain();
  other.data.boxes = ["2026-12-25"];
  other.write();
  const kept = new Save().data;
  const odd = [{ day: "2026-12-25", tries: [1, 1] }, { day: 5, tries: [] }, { day: "2026-12-25", tries: [0, 1, 2, 3] }, "tin"].map((box) => {
    localStorage.setItem(KEY, JSON.stringify({ box }));
    return new Save().data.box;
  });
  expect([kept.completed, kept.boxes.toSorted(), kept.box, odd]).toEqual([[], ["2026-12-20", "2026-12-25"], { day: "2026-12-20", tries: [2, 0] }, [null, null, null, null]]);
});
