import { expect, test } from "vitest";
import { sharpnessOf } from "../src/engine/how-sharp.ts";

const screens = { phone: { width: 390, height: 844, dense: 3 }, laptop: { width: 1440, height: 900, dense: 2 }, office: { width: 1920, height: 1080, dense: 1 } };
const rounded = ({ drawn, shown }: { drawn: number; shown: number }) => [drawn, shown].map((ratio) => Math.round(ratio * 100) / 100);

test("a phone's picture is counted in the dots of its own screen, so it is as sharp as on a laptop", () => {
  const seen = Object.fromEntries(Object.entries(screens).map(([screen, size]) => [screen, (["low", "medium", "high"] as const).map((quality) => rounded(sharpnessOf(quality, size)))]));
  expect(seen).toEqual({
    phone: [[1.91, 2.7], [2.13, 2.7], [2.46, 2.7]],
    laptop: [[1, 1.36], [1.08, 1.36], [1.36, 1.36]],
    office: [[1, 1], [1, 1], [1, 1]],
  });
});
