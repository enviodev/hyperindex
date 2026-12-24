import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { drive, type Driving, type Orders } from "../src/ride/driving.ts";
import { LINES } from "../src/ride/lines.ts";
import { line } from "../src/world/line.ts";

afterEach(() => line.off());

const STEP = 1 / 30;
const ORDERS: Orders = { stopAt: -500, braked: false, isFlat: false, isReaching: false, brakes: [] };
/** Drives until `seconds` are over, and gives every step. */
function journey(from: Driving, orders: Partial<Orders>, seconds: number): Driving[] {
  const steps = [from];
  while (steps.length <= seconds / STEP) steps.push(drive(steps.at(-1)!, { ...ORDERS, ...orders }, STEP));
  return steps;
}

test("the fast gear slows down for bends, so that nobody turns more than 22 degrees a second", () => {
  const ill = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    return journey({ z: 0, speed: 0, fast: true }, {}, 60).flatMap(({ z }, i, steps) => {
      const next = steps[i + 1];
      if (!next) return [];
      const turned = THREE.MathUtils.radToDeg(line.at(z).turn.angleTo(line.at(next.z).turn)) / STEP;
      return turned > 22 ? [`${chapter} at ${-z.toFixed(0)} m: ${turned.toFixed(1)} degrees a second`] : [];
    });
  });
  expect(ill).toEqual([]);
});

test("the cart rolls up to a stop in either gear, gently, and stands exactly there", () => {
  const arrivals = [false, true].map((fast) => {
    const steps = journey({ z: -60, speed: fast ? 13 : 6.4, fast }, { stopAt: -130 }, 30);
    const { z, speed } = steps.at(-1)!;
    const touch = steps.findIndex((step) => step.z === -130);
    return { z, speed, isGentle: steps[touch - 1]!.speed < 1.5, isFastAtTheEnd: steps[touch - 1]!.fast };
  });
  expect(arrivals).toEqual([
    { z: -130, speed: 0, isGentle: true, isFastAtTheEnd: false },
    { z: -130, speed: 0, isGentle: true, isFastAtTheEnd: false },
  ]);
});

test("every brake counts, and reaching for a thing is slower than any of them", () => {
  const settled = (orders: Partial<Orders>) => Number(journey({ z: 0, speed: 6.4, fast: false }, orders, 12).at(-1)!.speed.toFixed(2));
  expect({
    none: settled({}),
    halved: settled({ brakes: [0.5] }),
    halvedTwice: settled({ brakes: [0.5, 0.5] }),
    stopped: settled({ brakes: [0.5, 0] }),
    reaching: settled({ isReaching: true }),
    flat: settled({ isFlat: true }),
    braked: settled({ braked: true }),
  }).toEqual({ none: 6.4, halved: 3.2, halvedTwice: 1.6, stopped: 0, reaching: 1.5, flat: 3.84, braked: 0 });
});
