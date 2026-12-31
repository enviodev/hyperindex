// The table that the end of the game is played from. Whole rides through it are in model/den.check.ts and model/den.late.ts.
import { expect, test } from "vitest";
import { type Beat, DEN_BEATS, secondsBetweenCards, secondsForCards } from "../src/ride/good-ending/den-beats.ts";

const BEATS = Object.entries(DEN_BEATS) as [string, Beat][];

test("everything that begins in the den belongs to one beat, and each beat that waits for somebody has something to wait for", () => {
  const owned = BEATS.flatMap(([, { owns }]) => owns);
  expect({
    twice: owned.filter((one, i) => owned.indexOf(one) !== i),
    waitsForNothing: BEATS.filter(([, { holds, owns }]) => typeof holds !== "number" && owns.length === 0).map(([id]) => id),
  }).toEqual({ twice: [], waitsForNothing: [] });
});

test("a few cards are hung one by one and many are dealt out, and the view has time to get to them", () => {
  const tenths = (seconds: number) => Math.round(seconds * 10) / 10;
  const cards = [1, 3, 10].map((count) => ({ apart: Math.round(secondsBetweenCards(count) * 100) / 100, wide: tenths(secondsForCards(count, false)), upright: tenths(secondsForCards(count, true)) }));
  expect(cards).toEqual([{ apart: 0.7, wide: 2.1, upright: 3.5 }, { apart: 0.7, wide: 3.5, upright: 3.5 }, { apart: 0.21, wide: 3.5, upright: 3.5 }]);
});
