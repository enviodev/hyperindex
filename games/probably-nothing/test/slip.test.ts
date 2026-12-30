// What a card says stands between its heading and its last line, however many lines it takes.
import { expect, test } from "vitest";
import { inViewAt, PEGGED, SIZE, standsBetween } from "../src/play/slip.ts";
import { handlesAt } from "../src/world/wagon.ts";

test("one, two and three lines stay between the heading and the last line of a card, and are as large as fits", () => {
  const room = { from: 166, to: 430, most: 112 };
  const shown = [1, 2, 3].map((count) => {
    const { size, lines } = standsBetween(count, room);
    // The highest letters reach 0.78 of the size above the line they stand on, and the lowest 0.24 below it.
    return { size, isInside: lines[0]! - size * 0.78 >= room.from - 0.01 && lines.at(-1)! + size * 0.24 <= room.to + 0.01, count: lines.length };
  });
  expect(shown).toEqual([{ size: 112, isInside: true, count: 1 }, { size: 112, isInside: true, count: 2 }, { size: 87, isInside: true, count: 3 }]);
});

test("a paper stays where it belongs while it is in the picture, and comes along to its edge when the head is turned", () => {
  const paper = { x: 0, away: 1, half: 0.2 };
  const half = Math.PI / 8;
  const at = (yaw: number, half_ = half) => Math.round(inViewAt(paper, { yaw, half: half_ }) * 100) / 100;
  expect({ ahead: at(0), aLittle: at(0.15), left: at(0.35), right: at(-0.35), farRound: at(1.6), inATinyPicture: at(0.35, 0.05) }).toEqual({ ahead: 0, aLittle: 0, left: -0.16, right: 0.16, farRound: -0.31, inATinyPicture: -0.37 });
});

test("a paper that asks for the whistle leaves the ball on its cord in view", () => {
  /** Of the driver, and of the ball. Metres. */
  const [eye, ball] = [0.55, 0.03];
  const isClear = (["wide", "narrow"] as const).map((width) => {
    const [x, , z] = handlesAt(width === "narrow").whistle;
    const paper = PEGGED[width].clearOfWhistle;
    return (x + ball) / (eye - z) < (paper.x - (SIZE.width / 2) * 1.04) / (eye - paper.z);
  });
  expect(isClear).toEqual([true, true]);
});
