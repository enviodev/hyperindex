import { expect, it } from "vitest";
import { SamePage } from "../src/ride/same-page.ts";

it("everybody soon has the same page, whoever drew it and whoever is busy, and the busy ones catch up", () => {
  const room = new SamePage(12);
  const pass = (seconds: number) => {
    for (let time = 0; time < seconds; time += 0.1) room.update(0.1, () => {});
    return room.readers.map(({ shows }) => shows);
  };
  room.draw(3);
  const first = pass(5);
  for (const who of [0, 6, 7]) room.readers[who]!.isAway = true;
  room.draw(9);
  const withoutThem = pass(6);
  for (const reader of room.readers) reader.isAway = false;
  expect({ first, withoutThem, caughtUp: pass(3) }).toEqual({ first: Array(12).fill(3), withoutThem: [3, 9, 9, 9, 9, 9, 3, 3, 9, 9, 9, 9], caughtUp: Array(12).fill(9) });
});
