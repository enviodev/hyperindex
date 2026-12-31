import { expect, test } from "vitest";
import { jumpAt, rollOn, type Suitcase } from "../src/ride/set-pieces-late.ts";

// The suitcases of November 2022 roll out past the wagon. None of them is there all of a sudden, and none is suddenly gone.

const STEP = 1 / 240;
/** Metres that one may move in a step, and the share of its size by which it may grow. */
const MOST = { moves: 0.02, grows: 0.01 };
test("suitcases come and go little by little, and never run into each other", () => {
  const wagon = -100, all: Suitcase[] = Array.from({ length: 8 }, (_, i) => ({ z: wagon - 38 - i * 1.6, size: 0, speed: 2.6 * (i % 2 ? 1.1 : 0.9) }));
  const rolling = [...all];
  const worst = { moves: 0, grows: 0, closest: Infinity };
  let highest = 0;
  for (let second = 0; second < 40; second += STEP) {
    const before = all.map((one) => ({ ...one }));
    rollOn(rolling, STEP, wagon);
    for (const [i, one] of all.entries()) {
      worst.moves = Math.max(worst.moves, Math.abs(one.z - before[i]!.z) + 0.025 * Math.abs(jumpAt(one.z) - jumpAt(before[i]!.z)));
      worst.grows = Math.max(worst.grows, Math.abs(one.size - before[i]!.size));
      highest = Math.max(highest, jumpAt(one.z));
    }
    for (const [i, one] of rolling.slice(1).entries()) worst.closest = Math.min(worst.closest, rolling[i]!.z - one.z);
  }
  expect({ isSmooth: worst.moves < MOST.moves && worst.grows < MOST.grows, isApart: worst.closest >= 0.7 - 1e-9, jumps: highest > 0.99, left: rolling.length }).toEqual({ isSmooth: true, isApart: true, jumps: true, left: 0 });
});
