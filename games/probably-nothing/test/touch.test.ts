// One finger: what it means, and where the light is meanwhile.
import { expect, test } from "vitest";
import { DraggedView, Finger } from "../src/engine/finger.ts";
import { TrailingLight } from "../src/ride/trailing-light.ts";

const SIZE = { width: 390, height: 844 };
const FRAME = 1 / 60;

test("a finger that slides turns the head, one that stays is there to hold, and a tap is neither", () => {
  const after = (seconds: number, across: number) => {
    const finger = new Finger();
    for (let time = 0; time < seconds; time += FRAME) finger.update(FRAME, { x: (across * time) / seconds, y: 0 }, true, SIZE);
    return finger.does;
  };
  // The light and the zoom go along with one that has stayed, wherever it goes.
  const movesOn = new Finger();
  for (let i = 0; i < 120; i++) movesOn.update(FRAME, { x: i < 30 ? 0 : (i - 30) / 100, y: 0 }, true, SIZE);
  const busy = new Finger();
  busy.update(1, { x: 0, y: 0 }, false, SIZE);
  expect({ tap: after(0.1, 0), stays: after(0.5, 0.02), slides: after(0.15, 0.5), comesDownAndCreeps: after(3, 0.1), staysAndThenMoves: movesOn.does, busy: busy.does }).toEqual({ tap: "touches", stays: "stays", slides: "slides", comesDownAndCreeps: "stays", staysAndThenMoves: "stays", busy: "nothing" });
});

test("the picture goes along with a finger that drags it, on a little after that, and then stands still", () => {
  const view = new DraggedView();
  let left = 0, up = 0;
  const drag = (finger: { x: number; y: number } | null) => {
    const goes = view.update(FRAME, finger, { x: 0.4, y: 0.7 });
    left += goes.left;
    up += goes.up;
  };
  for (let i = 0; i <= 10; i++) drag({ x: i / 10, y: -i / 20 });
  const under = { left, up };
  for (let i = 0; i < 60; i++) drag(null);
  expect({ left: under.left, up: under.up, goesOn: left > under.left + 0.1 && left < under.left + 0.7, isUpDone: up === under.up, isMoving: view.isMoving }).toEqual({ left: expect.closeTo(0.72), up: expect.closeTo(0.49), goesOn: true, isUpDone: true, isMoving: false });
});

test("the light comes after a head that turns, late and a little too far, and goes to a finger that stays and along with it", () => {
  const light = new TrailingLight();
  const half = { x: 0.4, y: 0.7 };
  const run = (seconds: number, eye: { yaw: number; pitch: number }, goal: { x: number; y: number }, isHeld = false) => {
    const seen: number[] = [];
    for (let time = 0; time < seconds; time += FRAME) {
      light.update(FRAME, { eye, half, goal, isBusy: false, isHeld, isStill: false });
      seen.push(light.at.x);
    }
    return seen;
  };
  // To the left is more than nothing, so the light is left behind on the right.
  const turned = run(2, { yaw: 0.3, pitch: 0 }, { x: 0, y: 0 });
  run(2, { yaw: 0.3, pitch: 0 }, { x: -0.6, y: 0.5 });
  const onFinger = [Math.round(light.at.x * 10) / 10, Math.round(light.at.y * 10) / 10];
  const follows = run(0.6, { yaw: 0.3, pitch: 0 }, { x: 0.95, y: 0.5 }, true).at(-1)!;
  expect({ isLate: turned[0]! > 0.6, goesTooFar: Math.min(...turned) < -0.01 && Math.min(...turned) > -0.1, arrives: Math.abs(turned.at(-1)!) < 0.01, onFinger, isStillOnIt: Math.abs(follows - 0.95) < 0.03 })
    .toEqual({ isLate: true, goesTooFar: true, arrives: true, onFinger: [-0.6, 0.5], isStillOnIt: true });
});
