import { expect, test } from "vitest";
import * as toys from "../src/engine/toy-sounds.ts";

const RATE = 44100;
const { hum, MADE_OF, BREATHES: _, hit, ...rest } = toys;
const struck = Object.keys(MADE_OF).map((madeOf) => [madeOf, hit(RATE, madeOf as toys.MadeOf)] as const);
const once = [...struck, ...Object.entries(rest).map(([name, make]) => [name, make(RATE)] as const)];

test("every sound is loud enough to hear, never too loud, and starts and ends without a click", () => {
  const faults = once.flatMap(([name, samples]) => {
    const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
    return peak > 0.5 && peak < 0.95 && Math.abs(samples[0]!) < 0.001 && Math.abs(samples.at(-1)!) < 0.001 ? [] : [name];
  });
  expect(faults).toEqual([]);
});

test("the hum joins up with itself", () => {
  const samples = hum(RATE);
  const steps = samples.slice(1).map((sample, i) => Math.abs(sample - samples[i]!));
  expect(Math.abs(samples[0]! - samples.at(-1)!)).toBeLessThan(steps.reduce((most, step) => Math.max(most, step), 0));
});
