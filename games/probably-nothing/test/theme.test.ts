// The tune of the first screen goes round for as long as somebody stays in the room, so it must have no seam, and it is never too loud.
import { expect, test } from "vitest";
import { atOnce } from "../src/engine/in-slices.ts";
import { drawTheme, THEME_SECONDS } from "../src/engine/theme.ts";

test("the tune goes round without a seam, without a hole and without being too loud", () => {
  const { samples, rate, loopStart, loopEnd } = atOnce(drawTheme());
  const [from, to] = [Math.round(loopStart * rate), Math.round(loopEnd * rate)];
  // What comes before both ends of the round is the same, so nobody hears that it jumps.
  const seam = Array.from({ length: rate }, (_, i) => Math.abs(samples[from - 1 - i]! - samples[to - 1 - i]!));
  const loudest = (at: number, count: number) => samples.subarray(at, at + count).reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
  const seconds = Array.from({ length: Math.floor(THEME_SECONDS) }, (_, i) => loudest(i * rate, rate));
  expect({ jumps: Math.max(...seam) > 0.001, isTooLoud: Math.max(...seconds) > 0.8, quietSeconds: seconds.filter((peak) => peak < 0.1).length, endsAtBuffersEnd: to === samples.length }).toEqual({ jumps: false, isTooLoud: false, quietSeconds: 0, endsAtBuffersEnd: true });
});
