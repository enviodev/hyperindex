import { expect, test } from "vitest";
import { KeepingUp } from "../src/engine/keeping-up.ts";

type Quality = "high" | "medium" | "low";
const LOWER = { high: "medium", medium: "low", low: "low" } as const;

/** Runs a pretend machine for some seconds. `costs` is how long it takes to draw a frame, of which its screen shows one at every `tick`. */
function run(seconds: number, tick: number, costs: (drawn: { pixels: number; quality: Quality; now: number }) => number) {
  const keepingUp = new KeepingUp();
  let quality = "high" as Quality;
  const steps: string[] = [], at: number[] = [];
  for (let now = 0, i = 0; now < seconds; i++) {
    // Clocks are never quite even.
    const frame = Math.ceil(costs({ pixels: keepingUp.size ** 2, quality, now }) / tick - 1e-9) * tick + Math.sin(i * 1.7) * 0.0004;
    now += frame;
    const change = keepingUp.add(frame, quality !== "low");
    if (!change) continue;
    if (change === "plainer") quality = LOWER[quality];
    steps.push(change === "plainer" ? quality : String(keepingUp.size));
    at.push(now);
  }
  return { size: keepingUp.size, quality, steps: steps.join(" "), leastPause: Math.min(...at.slice(1).map((time, i) => time - at[i]!)) > 1.4, isStill: seconds - (at.at(-1) ?? 0) > 60 };
}

test("a smooth machine is left alone, and a phone that shows 30 frames a second to save its battery keeps its good picture", () => {
  const seen = { smooth: run(300, 1 / 60, () => 0.012), quick: run(300, 1 / 144, () => 0.004), saving: run(300, 1 / 30, () => 0.012) };
  expect(seen).toEqual({
    smooth: { size: 1, quality: "high", steps: "", leastPause: true, isStill: true },
    quick: { size: 1, quality: "high", steps: "", leastPause: true, isStill: true },
    saving: { size: 1, quality: "high", steps: "0.9 0.8 0.7 0.6 0.7 0.8 0.9 1", leastPause: true, isStill: true },
  });
});

test("the picture gets smaller in steps until it is smooth, tries a larger one less and less often, and grows back when the place gets lighter", () => {
  const heavy = run(300, 1 / 60, ({ pixels }) => 0.004 + 0.019 * pixels);
  const heavyFor20 = run(300, 1 / 60, ({ pixels, now }) => 0.004 + (now < 20 ? 0.019 : 0.008) * pixels);
  expect({ heavy, heavyFor20 }).toEqual({
    heavy: { size: 0.8, quality: "high", steps: "0.9 0.8 0.9 0.8 0.9 0.8 0.9 0.8 0.9 0.8", leastPause: true, isStill: true },
    heavyFor20: { size: 1, quality: "high", steps: "0.9 0.8 0.9 0.8 0.9 1", leastPause: true, isStill: true },
  });
});

test("the quality drops only when the smallest picture is still too slow, and what drawing doesn't slow down keeps its size", () => {
  const effects = { high: 0.08, medium: 0.045, low: 0.008 };
  const slow = run(300, 1 / 60, ({ pixels, quality }) => 0.006 + effects[quality] * (0.5 + 0.5 * pixels));
  const slowProcessor = run(300, 1 / 1000, () => 0.026);
  expect({ slow, slowProcessor }).toEqual({
    slow: { size: 1, quality: "low", steps: "0.9 0.8 0.7 0.6 medium low 0.7 0.8 0.9 1", leastPause: true, isStill: true },
    slowProcessor: { size: 1, quality: "high", steps: "0.9 0.8 0.7 0.6 0.7 0.8 0.9 1", leastPause: true, isStill: true },
  });
});
