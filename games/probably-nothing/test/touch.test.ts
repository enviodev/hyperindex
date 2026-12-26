// One finger: what it means, and where the light is meanwhile.
import { expect, test } from "vitest";
import { Finger, TrailingLight } from "../src/ride/touch.ts";

const SIZE = { width: 390, height: 844 };
const FRAME = 1 / 60;

test("a finger that slides turns the head, one that stays is there to hold, and a tap is neither", () => {
  const after = (seconds: number, across: number) => {
    const finger = new Finger();
    for (let time = 0; time < seconds; time += FRAME) finger.update(FRAME, { x: (across * time) / seconds, y: 0 }, true, SIZE);
    return finger.does;
  };
  const busy = new Finger();
  busy.update(1, { x: 0, y: 0 }, false, SIZE);
  expect({ tap: after(0.1, 0), stays: after(0.5, 0.02), slides: after(0.15, 0.5), staysAndThenMoves: after(3, 0.5), busy: busy.does }).toEqual({ tap: "touches", stays: "stays", slides: "slides", staysAndThenMoves: "stays", busy: "nothing" });
});

test("the light comes after a head that turns, late and a little too far, and goes to a finger that stays", () => {
  const light = new TrailingLight();
  const half = { x: 0.4, y: 0.7 };
  const run = (seconds: number, eye: { yaw: number; pitch: number }, goal: { x: number; y: number }) => {
    const seen: number[] = [];
    for (let time = 0; time < seconds; time += FRAME) {
      light.update(FRAME, { eye, half, goal, isBusy: false, isStill: false });
      seen.push(light.at.x);
    }
    return seen;
  };
  // To the left is more than nothing, so the light is left behind on the right.
  const turned = run(2, { yaw: 0.3, pitch: 0 }, { x: 0, y: 0 });
  run(2, { yaw: 0.3, pitch: 0 }, { x: -0.6, y: 0.5 });
  expect({ isLate: turned[0]! > 0.6, goesTooFar: Math.min(...turned) < -0.01 && Math.min(...turned) > -0.1, arrives: Math.abs(turned.at(-1)!) < 0.01, onFinger: [Math.round(light.at.x * 10) / 10, Math.round(light.at.y * 10) / 10] }).toEqual({ isLate: true, goesTooFar: true, arrives: true, onFinger: [-0.6, 0.5] });
});
