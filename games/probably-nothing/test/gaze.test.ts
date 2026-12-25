import { expect, test } from "vitest";
import { Gaze, type Look, OUTSIDE_AT } from "../src/engine/gaze.ts";

const FRAME = 1 / 60;
const duck: Look = { as: "thing", on: "duck", distance: 2 };
const bear: Look = { as: "thing", on: "bear", distance: 9 };
const room: Look = { as: "room", on: "cabin", distance: 3 };
const hole: Look = { as: "outside", on: "hole", distance: OUTSIDE_AT };

/** Looks at each for its seconds, and gives where the eye is after that and how often it changed its way. */
function watch(looks: readonly (readonly [Look | null, number])[], gaze = new Gaze()) {
  let [turns, way, before] = [0, 0, 1 / gaze.distance];
  for (const [look, seconds] of looks) {
    for (let t = 0; t < seconds - 1e-6; t += FRAME) {
      gaze.update(look, FRAME);
      const now = 1 / gaze.distance;
      const next = Math.abs(now - before) < 1e-5 ? way : Math.sign(now - before);
      if (next !== way) turns++;
      [way, before] = [next, now];
    }
  }
  return { distance: Number(gaze.distance.toFixed(1)), near: Number(gaze.near.toFixed(1)), far: Number(gaze.far.toFixed(1)), outside: Number(gaze.outside.toFixed(1)), turns };
}

test("the eye is on a thing soon after somebody has looked at it, goes out through a hole, and comes back", () => {
  expect({
    aThing: watch([[duck, 0.45]]),
    outAMoment: watch([[hole, 1.3]]),
    andBack: watch([[hole, 1.3], [null, 2]]),
  }).toEqual({
    aThing: { distance: 2.1, near: 0.3, far: 0.7, outside: 0, turns: 1 },
    outAMoment: { distance: 27, near: 0.8, far: 0, outside: 1, turns: 1 },
    andBack: { distance: 5, near: 0.2, far: 0.2, outside: 0.4, turns: 2 },
  });
});

test("it doesn't hunt: sweeping over things and holes pulls nothing, and a slip off a thing doesn't let go of it", () => {
  const sweep = Array.from({ length: 30 }, (_, i): [Look, number] => [[duck, 0.1], [bear, 0.1], [hole, 0.3]][i % 3] as [Look, number]);
  const between = Array.from({ length: 40 }, (_, i): [Look, number] => [i % 2 ? duck : bear, 0.15]);
  expect({
    sweep: watch(sweep).turns,
    slipping: watch([[duck, 1], ...Array.from({ length: 10 }, (_, i): [Look | null, number] => [i % 2 ? duck : null, 0.3])]).turns,
    sweepingOn: watch([[duck, 1], ...sweep.filter(([look]) => look !== duck)]).distance,
    inARoom: watch([[room, 1], ...Array.from({ length: 10 }, (_, i): [Look, number] => [i % 2 ? room : duck, 0.3])]).turns,
    betweenTwo: watch(between).turns <= Math.ceil((40 * 0.15) / 0.8) + 1,
  }).toEqual({ sweep: 0, slipping: 1, sweepingOn: 5, inARoom: 1, betweenTwo: true });
});

test("with less motion nothing is pulled, but what is held can be read", () => {
  const still = () => Object.assign(new Gaze(), { isStill: true });
  const mild = { distance: 5, near: 0, far: 0.2, outside: 0.7, turns: 0 };
  expect({ aThing: watch([[duck, 1]], still()), out: watch([[hole, 1]], still()), inTheHand: watch([[{ as: "held", on: "note", distance: 0.5 }, FRAME]], still()) }).toEqual({ aThing: mild, out: mild, inTheHand: { ...mild, distance: 0.5, turns: 1 } });
});

test("on a slow machine nothing is soft until something is looked at", () => {
  const slow = () => Object.assign(new Gaze(), { softAtRest: false });
  const [atRest, thing] = [watch([[null, 3]], slow()), watch([[duck, 1]], slow())];
  expect({ atRest: [atRest.near, atRest.far], thing: [thing.near, thing.far] }).toEqual({ atRest: [0, 0], thing: [0.3, 0.8] });
});
