import * as THREE from "three";
import { afterEach, expect, test } from "vitest";
import { drive, Driver, type Driving, lastStop, nextStop, type Orders, stoppingDistance } from "../src/ride/driving.ts";
import { LINES } from "../src/ride/lines.ts";
import { Random } from "../src/engine/math.ts";
import { line } from "../src/world/line.ts";
import { CRUISE } from "../src/world/pace.ts";

afterEach(() => line.off());

const STEP = 1 / 30;
const ORDERS: Orders = { goesTo: -500, isFast: false, isLingering: false, attention: 0, tellsOf: null, brakes: [] };
const at = (z: number, speed = 0, acceleration = 0): Driving => ({ z, speed, acceleration });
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
    return [false, true].flatMap((isFast) => journey(at(0), { goesTo: -560, isFast }, 120).flatMap(({ z }, i, steps) => {
      const next = steps[i + 1];
      if (!next) return [];
      const turned = THREE.MathUtils.radToDeg(line.at(z).turn.angleTo(line.at(next.z).turn)) / STEP;
      return turned > 22 ? [`${chapter} at ${-z.toFixed(0)} m: ${turned.toFixed(1)} degrees a second`] : [];
    }));
  });
  expect(ill).toEqual([]);
});

/** What nobody may ever feel more of: metres a second, that for each second, and that again for each second. A tram keeps to it. */
const SOFT = { speed: 3, acceleration: 1.2, jerk: 4 };
/** The most of everything that there was, step by step, and how much the last step before a stand took away. `lengths` are the seconds that each step took. */
function hardest(steps: readonly Driving[], lengths: readonly number[]) {
  const changes = steps.slice(1).map(({ speed }, i) => (speed - steps[i]!.speed) / lengths[i]!);
  const most = (values: number[]) => Math.max(0, ...values.map(Math.abs));
  // In a picture in which it stands the brake is off again, however it came to that.
  const before = (i: number) => (i === 0 || steps[i]!.speed === 0 ? 0 : changes[i - 1]!);
  const lasts = steps.slice(1).map(({ speed }, i) => (speed === 0 ? steps[i]!.speed : 0));
  // The speeds tell what it was in the middle of each step, so two of them are half of both apart.
  const between = (i: number) => (i === 0 || steps[i]!.speed === 0 ? lengths[i]! : (lengths[i]! + lengths[i - 1]!) / 2);
  return { speed: most(steps.map(({ speed }) => speed)), acceleration: most(changes), jerk: most(changes.map((change, i) => (change - before(i)) / between(i))), last: most(lasts) };
}
const HAIR = 1e-4;
/** The last step may be a snap as long as nobody can feel it. */
const LAST = 0.05;
const isSoft = ({ speed, acceleration, jerk, last }: ReturnType<typeof hardest>): boolean => speed <= SOFT.speed + HAIR && acceleration <= SOFT.acceleration + HAIR && jerk <= SOFT.jerk * (1 + HAIR * 100) && last <= LAST;

test("from any speed and any distance it comes to a stand exactly where it is sent, on or back, and nothing of it is a jolt, however many pictures a second there are", () => {
  const wrong: string[] = [];
  let tried = 0;
  for (const pictures of [20, 30, 60, 144]) for (let tenth = 0; tenth <= 12; tenth++) for (let half = 0; half <= 24; half += pictures === 30 ? 1 : 4) for (const way of pictures > 30 ? [1] : [1, -1]) {
    const [speed, metres] = [tenth / 4, half / 2 + 0.1];
    // What it can't stop at is somebody else's to say: see the test of a thing that is too near.
    if (stoppingDistance(speed, 0) > metres) continue;
    tried++;
    let now = at(0, speed * way);
    const steps = [now];
    for (let seconds = 0; seconds < 30 && (seconds === 0 || now.speed !== 0); seconds += 1 / pictures) steps.push((now = drive(now, { ...ORDERS, goesTo: -metres * way }, 1 / pictures)));
    // It was rolling as fast before.
    const worst = hardest(steps, steps.map(() => 1 / pictures));
    if (!isSoft(worst) || now.z !== -metres * way || now.speed !== 0) wrong.push(`${pictures} pictures, from ${speed} m/s, ${metres * way} m: ${JSON.stringify({ ...worst, ends: now })}`);
  }
  expect({ wrong, isEnough: tried > 500 }).toEqual({ wrong: [], isEnough: true });
});

test("whatever somebody does to it, one thing after another, there is no jolt in it, and nothing gets past a job", () => {
  const wrong: string[] = [];
  const random = new Random("a restless driver");
  for (const [chapter, stretches] of Object.entries(LINES)) {
    line.lay(stretches);
    for (let run = 0; run < 40; run++) {
      // Every fourth machine stumbles: some of its pictures take much longer than others.
      const pictures = [30, 60, 144, null][run % 4]!;
      const driver = new Driver(3);
      const barrier = -random.range(6, 30);
      const stops = [-10, -25, -40, -55, barrier].sort((one, other) => other - one);
      let now = at(3);
      const [steps, lengths]: [Driving[], number[]] = [[now], []];
      let orders = { isLingering: false, attention: 0, tellsOf: null as Orders["tellsOf"], brakes: [] as number[] };
      for (let seconds = 0, next = 0; seconds < 13; seconds += lengths.at(-1)!) {
        if (seconds >= next) {
          next = seconds + random.range(0.05, 2);
          const way = { ...now, stops, end: -100 };
          const thing = now.z - random.range(-2, 12);
          random.pick([() => driver.go(way), () => driver.go(way), () => driver.go(way), () => driver.stop(), () => driver.back(way), () => driver.standFor(thing, thing + 2, way), () => driver.standFor(thing, null, way), () => driver.reachFor(thing, way), () => driver.roll(random.range(-1, 1), way)])();
          orders = { isLingering: random.next() < 0.1, attention: random.next() < 0.3 ? random.next() : 0, tellsOf: random.next() < 0.2 ? { ahead: random.range(1, 14), secondsLeft: random.range(0, 8) } : null, brakes: random.next() < 0.3 ? [random.pick([0, 0.3, 0.6, 0.7])] : [] };
        }
        lengths.push(pictures === null ? random.pick([1 / 144, 1 / 60, 1 / 30, 1 / 20]) : 1 / pictures);
        steps.push((now = driver.drive(now, barrier, orders, lengths.at(-1)!)));
      }
      const worst = hardest(steps, lengths);
      const furthest = Math.min(...steps.map(({ z }) => z));
      if (!isSoft(worst) || furthest < barrier - 0.004) wrong.push(`${chapter}, run ${run}: ${JSON.stringify({ ...worst, past: barrier - furthest })}`);
    }
  }
  expect(wrong).toEqual([]);
});

test("the wagon moves in the first step after it is sent on, has gone a centimetre and a half after 0.3 s, and is up to speed in three seconds", () => {
  expect([30, 60, 144].map((pictures) => {
    const steps = [at(0)];
    while (steps.length <= pictures * 6) steps.push(drive(steps.at(-1)!, ORDERS, 1 / pictures));
    return { isAtOnce: steps[1]!.z < 0, isSeen: steps[Math.round(pictures * 0.3)]!.z <= -0.015, isUpToSpeedIn: steps.findIndex(({ speed }) => speed > CRUISE * 0.99) / pictures < 3 };
  })).toEqual(Array.from({ length: 3 }, () => ({ isAtOnce: true, isSeen: true, isUpToSpeedIn: true })));
});

test("STOP stands after 4.2 metres at the usual pace, in less than three seconds, and it stays there", () => {
  const steps = journey(at(-50, CRUISE), { goesTo: null }, 5);
  expect({ metres: round(-50 - steps.at(-1)!.z), asPlanned: round(stoppingDistance(CRUISE, 0)), ends: steps.at(-1)!.speed, after: steps.findIndex(({ speed }) => speed === 0) * STEP < 3 }).toEqual({ metres: 4.2, asPlanned: 4.2, ends: 0, after: true });
});

test("every brake counts, and reaching for a thing is slower than any of them", () => {
  const settled = (orders: Partial<Orders>) => round(journey(at(0, CRUISE), { goesTo: -5000, ...orders }, 12).at(-1)!.speed);
  expect({
    none: settled({}),
    halved: settled({ brakes: [0.5] }),
    halvedTwice: settled({ brakes: [0.5, 0.5] }),
    stopped: settled({ brakes: [0.5, 0] }),
    reaching: settled({ isLingering: true }),
    eyesAside: settled({ attention: 1 }),
    pressedTwice: settled({ attention: 1, isFast: true }),
  }).toEqual({ none: 3, halved: 1.5, halvedTwice: 0.75, stopped: 0, reaching: 1.5, eyesAside: 1.2, pressedTwice: 3 });
});

test("whoever hears about a thing on the way has it before them until the line is over, the wagon never looks stuck, and whoever is in a hurry hears it all too", () => {
  const SECONDS = 5.5;
  const heard = (ahead: number, isFast = false) => {
    let [now, slowest]: [Driving, number] = [at(0, 2.9), Infinity];
    for (let left = SECONDS; left > 0; left -= STEP) {
      now = drive(now, { ...ORDERS, isFast, tellsOf: { ahead: ahead + now.z - 1.6, secondsLeft: left } }, STEP);
      slowest = Math.min(slowest, now.speed);
    }
    return { isStillAhead: ahead + now.z > 0, looksStuck: slowest < 0.8 };
  };
  expect({ far: heard(12), near: heard(7), beside: heard(3), inAHurry: heard(15, true) }).toEqual({
    far: { isStillAhead: true, looksStuck: false }, near: { isStillAhead: true, looksStuck: false }, beside: { isStillAhead: false, looksStuck: false }, inAHurry: { isStillAhead: true, looksStuck: false },
  });
});

test("the next stop is further on and the last one further back, and never where the wagon stands already", () => {
  const stops = [-10, -40, -70];
  expect([3, -10, -10.4, -40.9, -55, -70].map((z) => [lastStop(stops, z), nextStop(stops, z)])).toEqual([[null, -10], [null, -40], [null, -40], [-10, -70], [-40, -70], [-40, null]]);
});

/** A line with three places to stand at. `barrier` is a job at the second one that nobody has left yet. */
function drives(presses: Record<number, (driver: Driver, now: Driving) => void>, seconds: number, barrier = -100): { z: number; wentFast: boolean } {
  const driver = new Driver(3);
  let now = at(3);
  let wentFast = false;
  for (let step = 0; step < seconds / STEP; step++) {
    presses[step * STEP]?.(driver, now);
    now = driver.drive(now, barrier, { isLingering: false, attention: 0, tellsOf: null, brakes: [] }, STEP);
    wentFast ||= driver.isFast;
  }
  return { z: round(now.z), wentFast };
}
const way = (now: Driving) => ({ ...now, stops: [-10, -40, -70], end: -100 });
const go = (driver: Driver, now: Driving) => driver.go(way(now));
const back = (driver: Driver, now: Driving) => driver.back(way(now));

test("it stands until somebody says GO, and then at every place, and GO on the way holds on to that, and once more is past it", () => {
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
    driver.goTo(thing, { ...at(z, 1), stops: [-10, -30], end: -100 });
    return driver.goesTo;
  };
  expect({ before: goalFrom(-4, -8), behind: goalFrom(-4, -14), justBeforeIt: goalFrom(-9.5, -14), fromThere: goalFrom(-10, -14), back: goalFrom(-14, -8) }).toEqual({ before: -8, behind: -10, justBeforeIt: -10, fromThere: -14, back: -8 });
});

test("it stands for a moment before it turns round, and whoever goes on isn't held to a place that it can't stop at any more", () => {
  const driver = new Driver(3);
  let now = at(-20, CRUISE);
  driver.standFor(-21, null, way(now));
  let stoodFor = 0;
  for (let seconds = 0; seconds < 10; seconds += STEP) {
    now = driver.drive(now, -100, { isLingering: false, attention: 0, tellsOf: null, brakes: [] }, STEP);
    if (now.speed === 0 && driver.goesTo !== null) stoodFor += STEP;
  }
  const goalFrom = (z: number) => {
    const late = new Driver(3);
    late.go({ ...way(at(z, CRUISE)) });
    return late.goesTo;
  };
  expect({ isRested: stoodFor >= 0.25 && stoodFor < 0.45, ends: round(now.z), inTime: goalFrom(-34), tooLate: goalFrom(-38) }).toEqual({ isRested: true, ends: -20.5, inTime: -40, tooLate: -70 });
});
