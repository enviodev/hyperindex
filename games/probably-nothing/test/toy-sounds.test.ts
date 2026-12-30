import { expect, test } from "vitest";
import { atOnce } from "../src/engine/in-slices.ts";
import { hum, TOY_SOUNDS } from "../src/engine/toy-sounds.ts";

const RATE = 44100;
const { hum: _, ...once } = TOY_SOUNDS;

test("every sound is loud enough to hear, never too loud, and starts and ends without a click", () => {
  const faults = Object.entries(once).flatMap(([name, { make, rate = RATE }]) => {
    const samples = atOnce(make(rate));
    const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    return peak > 0.5 && peak < 0.95 && Math.abs(samples[0]!) < 0.001 && Math.abs(samples.at(-1)!) < 0.001 ? [] : [name];
  });
  expect(faults).toEqual([]);
});

test("the hum joins up with itself", () => {
  const samples = atOnce(hum(RATE));
  const steps = samples.slice(1).map((sample, i) => Math.abs(sample - samples[i]!));
  expect(Math.abs(samples[0]! - samples.at(-1)!)).toBeLessThan(steps.reduce((most, step) => Math.max(most, step), 0));
});
