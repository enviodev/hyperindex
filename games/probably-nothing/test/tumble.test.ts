// A duck that is hit rocks, or lies on her side for a moment, and then she is back where the story has her.
import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import { pushOf, SECONDS, TIPS_FROM, tumbleAt, WAYS } from "../src/life/tumble.ts";

const round = (value: number) => Math.round(value * 1e6) / 1e6 + 0;

test("after any hit she stands as before within 1.52 s of a fall and 2.4 s of a push, and at the same second she stands alike at every picture rate", () => {
  const random = new Random(3);
  const wrong: string[] = [];
  let falls = 0;
  for (let i = 0; i < 200; i++) {
    const size = random.range(0.84, 1.85);
    const push = pushOf({ towards: random.range(-Math.PI, Math.PI), speed: random.range(0, 8), high: random.next(), size, room: { rocks: [TIPS_FROM], free: WAYS } });
    falls += Number(push.falls);
    const over = push.falls ? SECONDS.fall : SECONDS.rock;
    const seen = [30, 60, 144].map((rate) => {
      const poses: string[] = [];
      let furthest = 0;
      for (let picture = 0; picture <= rate * 3; picture++) {
        const { angle, squash, shakes } = tumbleAt(push, picture / rate);
        furthest = Math.max(furthest, Math.abs(angle));
        if (picture / rate >= over && (angle || squash || shakes)) wrong.push(`${i}: not back after ${picture / rate} s`);
        if (picture % (rate / 6) === 0) poses.push([angle, squash, shakes].map(round).join());
      }
      // However slow the pictures are, she never rocks further than she can come back from.
      if (furthest > (push.falls ? 1.35 : TIPS_FROM) + 1e-6) wrong.push(`${i}: ${furthest} rad`);
      return poses.join(" ");
    });
    if (new Set(seen).size > 1) wrong.push(`${i}: another pose at another rate`);
  }
  expect({ wrong, areBoth: falls > 40 && falls < 160, seconds: [round(SECONDS.fall), SECONDS.rock] }).toEqual({ wrong: [], areBoth: true, seconds: [1.52, 2.4] });
});
test("a ball at 3 m/s on the head of a duck a metre tall makes her rock, at 4 m/s she falls to the nearest side that is free, and where none is she rocks as far as she has room", () => {
  const hit = (speed: number, most: number, free: readonly number[]) => {
    const push = pushOf({ towards: 0.3, speed, high: 0.75, size: 1, room: { rocks: [most], free } });
    const angles = Array.from({ length: 240 }, (_, i) => tumbleAt(push, i / 100).angle);
    return [push.falls, Number(push.towards.toFixed(2)), Number(Math.max(...angles).toFixed(1))];
  };
  expect([hit(3, TIPS_FROM, WAYS), hit(4, TIPS_FROM, WAYS), hit(4, TIPS_FROM, [WAYS[4]!, WAYS[2]!]), hit(8, 0.15, [])]).toEqual([[false, 0.3, 0.6], [true, 0, 1.4], [true, 1.57, 1.4], [false, 0.3, 0.1]]);
});
