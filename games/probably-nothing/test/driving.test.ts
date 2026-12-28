import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { CRUISE, drive, Driver, type Driving, lastStop, nextStop, type Orders } from "../src/ride/driving.ts";
import { LINES } from "../src/ride/lines.ts";
import { line } from "../src/world/line.ts";

afterEach(() => line.off());

const STEP = 1 / 30;
const ORDERS: Orders = { goesTo: -500, isFast: false, isLingering: false, tellsOf: null, brakes: [] };
/** Drives until `seconds` are over, and gives every step. */
function journey(from: Driving, orders: Partial<Orders>, seconds: number): Driving[] {
  const steps = [from];
  while (steps.length <= seconds / STEP) steps.push(drive(steps.at(-1)!, { ...ORDERS, ...orders }, STEP));
  return steps;
}
const round = (value: number) => Math.round(value * 100) / 100;

test("the wagon slows down for bends, so that nobody turns more than 22 degrees a second", () => {
  const ill = Object.entries(LINES).flatMap(([chapter, stretches]) => {
    line.lay(stretches);
    return [false, true].flatMap((isFast) => journey({ z: 0, speed: 0 }, { goesTo: -560, isFast }, 120).flatMap(({ z }, i, steps) => {
      const next = steps[i + 1];
      if (!next) return [];
      const turned = THREE.MathUtils.radToDeg(line.at(z).turn.angleTo(line.at(next.z).turn)) / STEP;
      return turned > 22 ? [`${chapter} at ${-z.toFixed(0)} m: ${turned.toFixed(1)} degrees a second`] : [];
    }));
  });
  expect(ill).toEqual([]);
});

test("it sets off softly, pulls up by itself exactly where it is sent, on or back, and no change of speed is a jolt", () => {
  const sent = (from: number, goesTo: number, isFast = false) => {
    const steps = journey({ z: from, speed: 0 }, { goesTo, isFast }, 60);
    const changes = steps.slice(1).map(({ speed }, i) => Math.abs(speed - steps[i]!.speed) / STEP);
    // The last centimetres are rolled out, and end in a stand.
    return { ends: steps.at(-1), isSoft: Math.max(...changes.slice(0, -1).filter((_, i) => steps[i + 1]!.speed !== 0)) < (isFast ? 3.3 : 1.8), quickest: round(Math.max(...steps.map(({ speed }) => Math.abs(speed)))) };
  };
  expect({ near: sent(0, -26), farOn: sent(0, -150), inAHurry: sent(0, -100, true), back: sent(-26, 0) }).toEqual({
    near: { ends: { z: -26, speed: 0 }, isSoft: true, quickest: CRUISE },
    farOn: { ends: { z: -150, speed: 0 }, isSoft: true, quickest: CRUISE },
    inAHurry: { ends: { z: -100, speed: 0 }, isSoft: true, quickest: 10 },
    back: { ends: { z: 0, speed: 0 }, isSoft: true, quickest: CRUISE },
  });
});

test("the wagon moves at once when it is sent on, very softly, and is up to speed in a few seconds", () => {
  const steps = journey({ z: 0, speed: 0 }, { goesTo: -500 }, 6);
  const speedAfter = (seconds: number) => steps[Math.round(seconds / STEP)]!.speed;
  expect({ creepsAtOnce: speedAfter(0.1) > 0.02, isSoft: speedAfter(0.5) < 0.4, isUpToSpeedIn: steps.findIndex(({ speed }) => speed > CRUISE * 0.95) * STEP < 4 }).toEqual({ creepsAtOnce: true, isSoft: true, isUpToSpeedIn: true });
});

test("STOP stands within a metre and a half, and it stays there", () => {
  const steps = journey({ z: -50, speed: CRUISE }, { goesTo: null }, 5);
  expect({ within: -50 - steps.at(-1)!.z < 1.5, ends: steps.at(-1)!.speed, after: steps.findIndex(({ speed }) => speed === 0) * STEP < 1 }).toEqual({ within: true, ends: 0, after: true });
});

test("every brake counts, and reaching for a thing is slower than any of them", () => {
  const settled = (orders: Partial<Orders>) => round(journey({ z: 0, speed: CRUISE }, { goesTo: -5000, ...orders }, 12).at(-1)!.speed);
  expect({
    none: settled({}),
    halved: settled({ brakes: [0.5] }),
    halvedTwice: settled({ brakes: [0.5, 0.5] }),
    stopped: settled({ brakes: [0.5, 0] }),
    reaching: settled({ isLingering: true }),
  }).toEqual({ none: 3, halved: 1.5, halvedTwice: 0.75, stopped: 0, reaching: 1.5 });
});

test("whoever hears about a thing on the way has it before them until the line is over, the wagon never looks stuck, and in a hurry nothing holds it", () => {
  const SECONDS = 5.5;
  const heard = (ahead: number, isFast = false) => {
    let [now, slowest]: [Driving, number] = [{ z: 0, speed: isFast ? 10 : 2.9 }, Infinity];
    for (let left = SECONDS; left > 0; left -= STEP) {
      now = drive(now, { ...ORDERS, isFast, tellsOf: { ahead: ahead + now.z, secondsLeft: left } }, STEP);
      slowest = Math.min(slowest, now.speed);
    }
    return { isStillAhead: ahead + now.z > 0, looksStuck: slowest < 0.8 };
  };
  expect({ far: heard(12), near: heard(7), beside: heard(3), inAHurry: heard(10, true) }).toEqual({
    far: { isStillAhead: true, looksStuck: false }, near: { isStillAhead: true, looksStuck: false }, beside: { isStillAhead: false, looksStuck: false }, inAHurry: { isStillAhead: false, looksStuck: false },
  });
});

test("the next stop is further on and the last one further back, and never where the wagon stands already", () => {
  const stops = [-10, -40, -70];
  expect([3, -10, -10.4, -40.9, -55, -70].map((z) => [lastStop(stops, z), nextStop(stops, z)])).toEqual([[null, -10], [null, -40], [null, -40], [-10, -70], [-40, -70], [-40, null]]);
});

/** A line with three places to stand at. `barrier` is a job at the second one that nobody has left yet. */
function drives(presses: Record<number, (driver: Driver, now: Driving) => void>, seconds: number, barrier = -100): { z: number; wentFast: boolean } {
  const driver = new Driver(3);
  let now: Driving = { z: 3, speed: 0 };
  let wentFast = false;
  for (let step = 0; step < seconds / STEP; step++) {
    presses[step * STEP]?.(driver, now);
    now = driver.drive(now, barrier, { isLingering: false, tellsOf: null, brakes: [] }, STEP);
    wentFast ||= driver.isFast;
  }
  return { z: round(now.z), wentFast };
}
const way = (now: Driving) => ({ ...now, stops: [-10, -40, -70], end: -100 });
const go = (driver: Driver, now: Driving) => driver.go(way(now));
const back = (driver: Driver, now: Driving) => driver.back(way(now));

test("it stands until somebody says GO, and then at every place, and GO on the way is sooner there, and once more is past it", () => {
  expect({
    nobody: drives({}, 60),
    once: drives({ 0: go }, 60),
    pressedTwice: drives({ 0: go, 0.5: go }, 60),
    thrice: drives({ 0: go, 20: go, 40: go }, 60),
    twiceOnTheWay: drives({ 0: go, 2: go }, 60),
    thriceOnTheWay: drives({ 0: go, 1: go, 2: go }, 60),
    toTheEnd: drives({ 0: go, 20: go, 40: go, 60: go, 80: go }, 100),
    intoAJob: drives({ 0: go, 1: go, 2: go, 3: go }, 60, -40),
  }).toEqual({
    nobody: { z: 3, wentFast: false },
    once: { z: -10, wentFast: false },
    pressedTwice: { z: -10, wentFast: false },
    thrice: { z: -70, wentFast: false },
    twiceOnTheWay: { z: -10, wentFast: true },
    thriceOnTheWay: { z: -40, wentFast: true },
    toTheEnd: { z: -100, wentFast: false },
    intoAJob: { z: -40, wentFast: true },
  });
});

test("BACK goes to the place before and no further than the start, STOP stands anywhere, and the wheel rolls it a little", () => {
  const stop = (driver: Driver) => driver.stop();
  const roll = (metres: number) => (driver: Driver, now: Driving) => driver.roll(metres, way(now));
  const stopped = drives({ 0: go, 2: stop }, 60).z;
  expect({
    back: drives({ 0: go, 20: go, 40: back }, 60).z,
    twice: drives({ 0: go, 20: go, 40: go, 60: back, 61: back }, 90).z,
    toTheStart: drives({ 0: go, 20: back, 40: back }, 60).z,
    isStoppedBetween: stopped < 3 && stopped > -10,
    andOn: drives({ 0: go, 2: stop, 10: go }, 60).z,
    rolled: drives({ 0: roll(1.5) }, 20).z,
    rolledALot: drives({ 0: roll(500) }, 20).z,
    rolledBack: drives({ 0: go, 20: roll(-1) }, 40).z,
  }).toEqual({ back: -10, twice: -10, toTheStart: 3, isStoppedBetween: true, andOn: -10, rolled: 1.5, rolledALot: 0, rolledBack: -9 });
});

test("reaching for what is too far away brings the wagon to where a hand gets to it, and not past it, also when it was on its way to somewhere else", () => {
  const reach = (driver: Driver, now: Driving) => driver.reachFor(-8, way(now));
  expect({
    standing: drives({ 0: reach }, 60).z,
    onItsWay: drives({ 0: go, 1: reach }, 60).z,
    inAHurry: drives({ 0: go, 1: go, 1.5: reach }, 60).z,
    alreadyThere: drives({ 0: (driver, now) => driver.goTo(-6.5, way(now)), 30: reach }, 60).z,
  }).toEqual({ standing: -5.5, onItsWay: -5.5, inAHurry: -5.5, alreadyThere: -6.5 });
});

test("the wagon doesn't roll past something worth seeing to get to a thing that somebody looks at behind it", () => {
  const goalFrom = (z: number, thing: number) => {
    const driver = new Driver(0);
    driver.goTo(thing, { z, speed: 1, stops: [-10, -30], end: -100 });
    return driver.goesTo;
  };
  expect({ before: goalFrom(-4, -8), behind: goalFrom(-4, -14), justBeforeIt: goalFrom(-9.5, -14), fromThere: goalFrom(-10, -14), back: goalFrom(-14, -8) }).toEqual({ before: -8, behind: -10, justBeforeIt: -10, fromThere: -14, back: -8 });
});
