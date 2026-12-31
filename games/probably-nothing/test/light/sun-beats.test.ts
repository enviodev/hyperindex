import * as THREE from "three";
import { beforeAll, expect, test } from "vitest";
import { NEW_THINGS } from "../../src/ride/hall-book.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { type Beat, BEATS, beatIn, HOURS, lightWay } from "../../src/world/daylight-hours.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { openWorld, SCREENS } from "../model/world.ts";
import { type Dot, LightOnPaper, lightOf, lstarOf, oklabDistance, type Rgb } from "./lens-on-paper.ts";

// The sun goes with the story: a cloud stands over the DAO while the money drains, and the weekend is grey until Monday. It is felt and not noticed, so it never jumps,
// and it never takes so much that a hall is gloomy. That every hall and every scene keeps its beam on every beat is in test/sunbeams.test.ts.

const STEP = 1 / 60;
/** In a row for so many pictures nothing is looked at: ten looks a second. */
const PICTURES = 6;
/** Nothing that changes by less than this in a second can flash. */
const MOST_A_SECOND = 5;
interface Told {
  /** The floor in the sun on each beat, with no clouds drifting by. */
  floors: Rgb[];
  /** How strong the sun or the moon is on each, in the numbers of its hour. */
  powers: number[];
  /** The most that it changes in a second while the wagon goes from beat to beat, in L*. */
  fastest: number;
}
const told = {} as Record<RideId, Told>;
/** The same for somebody who goes through four halls in the time that one beat takes: the heaviest cloud that ever was, and the one that it ends with. */
let rushed: { fastest: number; heaviest: number; last: number };
let still: { lasts: number; isCovered: boolean; drifts: boolean };

const zOf = (hall: number): number => -(hall + 0.5) * HALL_LENGTH;
function floorInSun(ride: Ride, hour: Beat["hour"]): Rgb {
  const z = -HALL_LENGTH, dot: Dot = { paint: lightOf(ride.tunnel.style.bounce.floor), at: new THREE.Vector3(1.2, 0, z - 4), normal: new THREE.Vector3(0, 1, 0), eye: new THREE.Vector3(0, 1.55, z) };
  return LightOnPaper.of(ride, lightWay(HOURS[hour])).seen(dot, { sun: {} });
}
const brightness = (ride: Ride): number => lstarOf(floorInSun(ride, "afternoon"));
/** Rides for `seconds` and says how fast the floor ever changed. */
function fastestOn(ride: Ride, seconds: number, at: (part: number) => number): number {
  let most = 0, last = brightness(ride);
  for (let i = 1; i <= seconds / STEP; i++) {
    ride.daylight.update(STEP, at((i * STEP) / seconds), ride.camera);
    if (i % PICTURES > 0) continue;
    const now = brightness(ride);
    most = Math.max(most, Math.abs(now - last) / (PICTURES * STEP));
    last = now;
  }
  return most;
}
beforeAll(async () => {
  const world = await openWorld({ size: SCREENS.computer });
  for (const id of RIDES) {
    world.startAgain({ size: { ...SCREENS.computer, isStill: true } });
    const quiet = await world.ride(id);
    quiet.tunnel.update(0, -HALL_LENGTH);
    const powers: number[] = [];
    const floors = BEATS[id].map(({ hall, hour }) => {
      quiet.daylight.setTime(id);
      quiet.daylight.update(0, zOf(hall), quiet.camera);
      powers.push((quiet.daylight as unknown as { now: { power: number } }).now.power);
      return floorInSun(quiet, hour);
    });
    if (id === "dao") {
      quiet.daylight.setTime(id);
      quiet.daylight.update(0, 0, quiet.camera);
      const seen = [brightness(quiet)];
      while (seen.length < 200) {
        quiet.daylight.update(0.1, zOf(2), quiet.camera);
        seen.push(brightness(quiet));
      }
      const end = seen.at(-1)!, arrives = seen.findIndex((now) => now === end);
      still = { lasts: arrives / 10, isCovered: end < seen[0]! - 3, drifts: new Set(seen.slice(arrives)).size > 1 };
    }
    quiet.dispose();
    world.startAgain({ size: SCREENS.computer });
    const ride = await world.ride(id);
    ride.tunnel.update(0, -HALL_LENGTH);
    ride.daylight.update(0, 0, ride.camera);
    told[id] = { floors, powers, fastest: Math.max(...BEATS[id].slice(1).map(({ hall }) => fastestOn(ride, 8, () => zOf(hall)))) };
    if (id === "weekend") {
      ride.daylight.setTime(id);
      ride.daylight.update(0, 0, ride.camera);
      const cloud = (): number => (ride.daylight as unknown as { cover: number }).cover;
      let heaviest = 0;
      const go = (to: (part: number) => number) => (part: number) => {
        heaviest = Math.max(heaviest, cloud());
        return zOf(to(part));
      };
      const fastest = Math.max(fastestOn(ride, 6, go((part) => 4 * part)), fastestOn(ride, 12, go(() => 4)));
      rushed = { fastest, heaviest, last: cloud() };
    }
    ride.dispose();
  }
}, 200_000);

test("every beat can be seen on the floor, and none of them makes a hall gloomy", () => {
  const wrong = RIDES.flatMap((id) => told[id].floors.flatMap((floor, i, all) => {
    const by = i === 0 ? Infinity : oklabDistance(all[i - 1]!, floor), bright = lstarOf(floor);
    return by >= 1.2 && bright >= 60 ? [] : [`${id}, hall ${BEATS[id][i]!.hall}: ${by.toFixed(1)} from the beat before, L* ${bright.toFixed(1)}`];
  }));
  expect(wrong).toEqual([]);
});
test("a heavy cloud stays for two halls at most", () => {
  const long = RIDES.filter((id) => BEATS[id].some(({ hall, cover }, i, all) => cover > 0.4 && (all[i + 1]?.hall ?? Infinity) - hall > 2));
  expect(long).toEqual([]);
});
test("after a cloud the sun is stronger than under it, and the floor is brighter if the hour is the same", () => {
  // A later sun is redder, and red is darker: on a white floor that is as much as a cloud.
  const weaker = RIDES.flatMap((id) => BEATS[id].flatMap(({ hall, hour, cover }, i, all) => {
    const before = all[i - 1], { powers, floors } = told[id];
    if (!before || cover >= before.cover) return [];
    return powers[i]! > powers[i - 1]! && (hour !== before.hour || lstarOf(floors[i]!) > lstarOf(floors[i - 1]!)) ? [] : [`${id} ${hall}`];
  }));
  expect(weaker).toEqual([]);
});
test("light never jumps, from beat to beat, under clouds that drift, and with four halls in the time of one beat", () => {
  expect({ jumps: RIDES.filter((id) => told[id].fastest > MOST_A_SECOND), rushed: rushed.fastest > MOST_A_SECOND }).toEqual({ jumps: [], rushed: false });
});
test("a beat that comes too soon waits for the one before it to be there", () => {
  const [heavy, last] = [2, 4].map((hall) => beatIn("weekend", hall).cover);
  expect({ heaviest: rushed.heaviest, last: rushed.last }).toEqual({ heaviest: heavy, last });
});
test("with less motion a cloud takes longer, stays, and nothing drifts", () => {
  expect(still).toEqual({ lasts: expect.closeTo(10, 0), isCovered: true, drifts: false });
});
test("whatever is drawn in the dust stands in the sun that it was drawn for", () => {
  const moved = RIDES.flatMap((id) => NEW_THINGS[id].filter(({ what }) => what.endsWith("in the dust")).filter(({ hall }) => beatIn(id, hall) !== BEATS[id][0]).map(({ what }) => what));
  expect(moved).toEqual([]);
});
