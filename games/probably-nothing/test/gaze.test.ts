import { expect, test } from "vitest";
import { AHEAD, Gaze, type Look, OUTSIDE_AT } from "../src/engine/gaze.ts";

const FRAME = 1 / 60;
const note: Look = { as: "held", distance: 0.5 };
const hole: Look = { as: "outside", distance: OUTSIDE_AT };

/** Goes from one to the next, each a look or the metres to what the pointer is on, and tells how the eye is after that. */
function watch(looks: readonly (readonly [Look | number | null, number])[], gaze = new Gaze()) {
  for (const [on, seconds] of looks) for (let t = 0; t < seconds - 1e-6; t += FRAME) typeof on === "number" ? gaze.update(null, on, FRAME) : gaze.update(on, null, FRAME);
  return { distance: Number(gaze.distance.toFixed(1)), near: Number(gaze.near.toFixed(1)), far: Number(gaze.far.toFixed(1)), outside: Number(gaze.outside.toFixed(1)) };
}

test("the eye is on what the pointer is on a moment after it, unless something is held up or somebody leans out", () => {
  expect({
    near: watch([[9, 1], [2, 0.12]]),
    farAgain: watch([[2, 1], [9, 0.15]]).distance > 7,
    nothing: watch([[null, 1]]).distance,
    aNote: watch([[9, 1], [note, 1]]),
    out: watch([[2, 1], [hole, 2]]),
    andBack: watch([[hole, 2], [4, 1]]),
  }).toEqual({
    near: { distance: 2.1, near: 0.1, far: 0.2, outside: 0 },
    farAgain: true,
    nothing: AHEAD,
    aNote: { distance: 0.5, near: 0, far: 0.6, outside: 0 },
    out: { distance: 30, near: 0.4, far: 0, outside: 1 },
    andBack: { distance: 4, near: 0.1, far: 0.2, outside: 0 },
  });
});

test("with less motion nothing is soft and nothing is pulled, but what is behind something held", () => {
  const still = () => Object.assign(new Gaze(), { isStill: true });
  const sharp = { near: 0, far: 0, outside: 0 };
  expect({ aThing: watch([[2, FRAME]], still()), out: watch([[hole, FRAME]], still()), inTheHand: watch([[note, FRAME]], still()) }).toEqual({ aThing: { ...sharp, distance: 2 }, out: { ...sharp, distance: 30 }, inTheHand: { ...sharp, far: 0.2, distance: 0.5 } });
});

test("on a slow machine nothing is soft until something is held up", () => {
  const slow = () => Object.assign(new Gaze(), { softAtRest: false });
  const [pointing, reading] = [watch([[2, 1]], slow()), watch([[note, 1]], slow())];
  expect({ pointing: [pointing.near, pointing.far], reading: [reading.near, reading.far] }).toEqual({ pointing: [0, 0], reading: [0, 0.6] });
});
