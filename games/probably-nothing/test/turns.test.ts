import { expect, test } from "vitest";
import { TURNS, turnsToBlanket } from "../src/cabin/turns.ts";

test("the head turns until the last year on the blanket is in the picture, however narrow that is", () => {
  const end = -2.9;
  const seen = [0.3, 0.45, 0.8].map((half) => turnsToBlanket(end, half) - half < end);
  expect({ seen, onAWideScreen: turnsToBlanket(end, 0.8) }).toEqual({ seen: [true, true, true], onAWideScreen: TURNS.toBlanket });
});
