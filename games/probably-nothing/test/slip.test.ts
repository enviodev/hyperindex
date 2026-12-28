// What a card says stands between its heading and its last line, however many lines it takes.
import { expect, test } from "vitest";
import { standsBetween } from "../src/play/slip.ts";

test("one, two and three lines stay between the heading and the last line of a card, and are as large as fits", () => {
  const room = { from: 166, to: 430, most: 112 };
  const shown = [1, 2, 3].map((count) => {
    const { size, lines } = standsBetween(count, room);
    // The highest letters reach 0.78 of the size above the line they stand on, and the lowest 0.24 below it.
    return { size, isInside: lines[0]! - size * 0.78 >= room.from - 0.01 && lines.at(-1)! + size * 0.24 <= room.to + 0.01, count: lines.length };
  });
  expect(shown).toEqual([{ size: 112, isInside: true, count: 1 }, { size: 112, isInside: true, count: 2 }, { size: 87, isInside: true, count: 3 }]);
});
