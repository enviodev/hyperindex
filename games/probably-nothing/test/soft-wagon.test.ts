import { expect, test } from "vitest";
import { type Driving, Driver, MOST_ACCELERATION, stoppingDistance } from "../src/ride/driving.ts";
import { bookOf } from "../src/ride/hall-book.ts";
import { LINES } from "../src/ride/lines.ts";
import { Steering } from "../src/ride/steering.ts";
import { stopsOf } from "../src/ride/stops.ts";
import { MORNING, STORY } from "../src/story/script.ts";
import { RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { CRUISE } from "../src/world/pace.ts";
import { HEARD_ELSEWHERE, NAMES_NOTHING, nounOf, SHOWS, shownBy, wordsOf } from "./shared/what-words-show.ts";

/** Metres to a thing at which somebody turns to it. */
const DISTANCES = Array.from({ length: 24 }, (_, i) => 1.6 + (i * 8.4) / 23);
/** What is nearer when the eyes turn to it may go by, and the wagon comes back for it in so many seconds. */
const NEAR = { metres: 5, seconds: 6.7, ahead: 0.5, back: 3.2 };
const STEP = 1 / 30;

interface Thing {
  name: string;
  x: number;
  z: number;
}
/** Everything beside the line that somebody may look at, and what hangs in every hall of it. */
function thingsOf(ride: (typeof RIDES)[number]): Thing[] {
  const booked = bookOf(ride).filter(({ kind, side, isLight }) => kind !== "job" && kind !== "approach" && side !== 0 && !isLight).map(({ owner, hall, side, into, x }) => ({ name: owner, x: (side * (x[0] + x[1])) / 2, z: -hall * HALL_LENGTH - (into[0] + into[1]) / 2 }));
  const tags = Array.from({ length: 6 }, (_, hall) => ({ name: `a tag in hall ${hall + 1}`, x: hall % 2 ? 2.1 : -2.1, z: -(hall + 1) * HALL_LENGTH - 2 - hall * 1.7 }));
  return [...booked, ...tags];
}
/** Somebody rolls along, looks at a thing from so far away, and goes on looking. */
function looksAt({ x, z }: Thing, from: number, ride: string): { ahead: number; wentBack: number; seconds: number } {
  const [driver, steering] = [new Driver(3), new Steering()];
  const stops = stopsOf(ride).map((stop) => stop.z);
  let now: Driving = { z: z + from, speed: CRUISE, acceleration: 0 };
  driver.go({ ...now, stops, end: -900 });
  let furthest = now.z, before = Infinity, stoodAt = 0;
  for (let seconds = 0; seconds < 12; seconds += STEP) {
    const wish = steering.update(STEP, { angle: Math.atan2(Math.abs(x), now.z - z), thing: { x, z }, isAtRest: false, isOnWords: false });
    // Whatever is told at the next stop would never be heard, so that is where it stands.
    const way = { ...now, stops: [], end: -900 };
    if (wish.to === "stand") driver.stop();
    else if (wish.to === "thing") driver.standFor(wish.z, wish.place, way);
    now = driver.drive(now, -900, { isLingering: false, attention: steering.attention, tellsOf: null, brakes: [] }, STEP);
    furthest = Math.min(furthest, now.z);
    if (now.speed !== 0) stoodAt = seconds;
    before = Math.min(before, now.z);
  }
  return { ahead: now.z - z, wentBack: now.z - furthest, seconds: stoodAt };
}

test("what somebody looks at ends up in front of them, and the wagon only goes back for what it has passed", () => {
  const wrong = new Set<string>();
  let [tried, mostBack] = [0, 0];
  for (const ride of RIDES) {
    line.lay(LINES[ride]!);
    for (const thing of thingsOf(ride)) for (const from of DISTANCES) {
      const { ahead, wentBack, seconds } = looksAt(thing, from, ride);
      tried++;
      mostBack = Math.max(mostBack, wentBack);
      const hasPassed = ahead - wentBack < 0;
      const isRight = hasPassed ? from < NEAR.metres && ahead >= NEAR.ahead - 0.01 && seconds <= NEAR.seconds : ahead >= 0;
      const isBackForNothing = !hasPassed && wentBack > 0.01;
      if (!isRight || isBackForNothing) wrong.add(`${ride}, ${thing.name}, ${thing.x.toFixed(1)} m to the side, from ${from.toFixed(1)} m: it is ${ahead.toFixed(2)} m ahead after ${seconds.toFixed(1)} s, and the wagon went back ${wentBack.toFixed(2)} m`);
    }
  }
  expect({ wrong: [...wrong].slice(0, 20), isEnough: tried > 5000, isBackAtMost: mostBack <= NEAR.back }).toEqual({ wrong: [], isEnough: true, isBackAtMost: true });
});

test("nothing that the wagon has to stand at comes nearer than it can stop, on any ride", () => {
  const needs = stoppingDistance(CRUISE, 0);
  const tooNear = RIDES.flatMap((ride) => {
    const barriers = stopsOf(ride).filter(({ kind }) => kind === "job" || kind === "mirror").map(({ id, z }) => ({ id, z })).sort((one, other) => other.z - one.z);
    return barriers.flatMap(({ id, z }, i) => ((barriers[i - 1]?.z ?? 3) - z >= needs || (barriers[i - 1]?.z ?? 3) === z ? [] : [`${ride}: ${id}`]));
  });
  expect({ tooNear, isHalted: needs > CRUISE ** 2 / (2 * MOST_ACCELERATION) }).toEqual({ tooNear: [], isHalted: true });
});

test("every word that names something says what somebody sees when they hear it, or that they know it already", () => {
  const lines = [...Object.entries(STORY).map(([id, { ride }]) => ({ id, ride })), { id: "morning", ride: MORNING.ride }].flatMap(({ id, ride }) => ride.flatMap(({ hall, lines: said }) => said.map(([, text]) => ({ place: `${id} ${hall}`, text }))));
  const [unknown, neverSaid, used, heard]: [string[], string[], Set<string>, Set<string>] = [[], [], new Set(), new Set(HEARD_ELSEWHERE)];
  for (const { place, text } of lines) for (const word of wordsOf(text)) {
    const noun = nounOf(word);
    if (noun === null) {
      if (!NAMES_NOTHING.has(word) && !NAMES_NOTHING.has(word.replace(/'s$/, ""))) unknown.push(`"${word}" in "${text}" (${place})`);
      continue;
    }
    used.add(noun);
    if (shownBy(noun, place) === "said before" && !heard.has(noun)) neverSaid.push(`"${word}" in "${text}" (${place})`);
    heard.add(noun);
  }
  expect({ unknown, neverSaid, leftOver: Object.keys(SHOWS).filter((noun) => !used.has(noun)) }).toEqual({ unknown: [], neverSaid: [], leftOver: [] });
});
