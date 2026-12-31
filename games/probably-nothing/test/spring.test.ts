import { expect, test } from "vitest";
import { Spring } from "../src/engine/spring.ts";

test("a spring is in the same place at 30 pictures a second as at 144, goes as far as it was pushed, and comes to rest", () => {
  const after = (pictures: number, seconds: number) => {
    const spring = new Spring(3, 0.35);
    spring.push(0.2);
    for (let i = 0; i < pictures * seconds; i++) spring.to(0, 1 / pictures);
    return spring.value;
  };
  const furthest = Math.max(...Array.from({ length: 200 }, (_, i) => after(1000, i / 1000)));
  const slow = new Spring(2, 1);
  const passed = Array.from({ length: 200 }, () => slow.to(1, 1 / 60)).some((value) => value > 1.0001);
  expect({ apart: Math.abs(after(30, 0.2) - after(144, 0.2)) < 0.002, isSame: Math.abs(after(30, 1) - after(90, 1)) < 1e-9, furthest: Math.round(furthest * 1000) / 1000, rests: Math.abs(after(60, 3)) < 1e-6, passed, gets: Math.round(slow.value * 1000) / 1000 })
    .toEqual({ apart: true, isSame: true, furthest: 0.2, rests: true, passed: false, gets: 1 });
});
