// The halls that go all one colour on purpose: they swell, they say it without colour, and they leave nothing behind.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORKS } from "../src/collapse/forks.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { lyingHall } from "../src/ride/lying-toys.ts";
import { loadRooms, ROOMS, roomHalls } from "../src/ride/rooms/index.ts";
import type { RoomHost } from "../src/ride/rooms/room.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { HallPaint, PAINT_SECONDS } from "../src/world/hall-paint.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function rideOf(look: string, from: number, { fast = false, talks = false, reducedMotion = false } = {}) {
  const halls = Array.from({ length: 44 }, () => ({ paint: new HallPaint() }));
  const heard: string[] = [];
  const audio = new Proxy({}, { get: (_, name) => (...values: number[]) => heard.push(name === "gateMusic" ? `music ${values[0]}` : String(name)) });
  const ride = { scene: new THREE.Scene(), tunnel: { halls, falls: null }, brakes: new Map<string, number>(), fast, isNarrow: false, z: -from * HALL_LENGTH, services: { audio, talk: { busy: talks }, gfx: { quality: "low", reducedMotion } } };
  const rooms = await loadRooms(look, ride as unknown as RoomHost);
  /** Goes on until that hall, and says what the paint of every painted hall did fastest on the way. */
  const rollTo = (hall: number) => {
    let quickest = 0;
    let seconds = 0;
    const most = new Map<number, string>();
    while (ride.z > -hall * HALL_LENGTH) {
      ride.z -= (fast ? 13 : 6.4) * [...ride.brakes.values()].reduce((share, brake) => share * brake, 1) * DT;
      const before = halls.map(({ paint }) => paint.amount);
      for (const { paint } of halls) paint.update(DT);
      for (const room of rooms) room.update(DT);
      for (const [i, { paint }] of halls.entries()) {
        quickest = Math.max(quickest, Math.abs(paint.amount - before[i]!) / DT);
        if (paint.amount === 1) most.set(i, `${most.get(i)?.includes(paint.color.getHexString()) ? most.get(i) : `${most.get(i) ?? ""}#${paint.color.getHexString()}`}`);
      }
      seconds += DT;
    }
    return { seconds, isSlow: quickest < 1.6, full: Object.fromEntries(most) };
  };
  return { ride, rooms, halls, heard, rollTo, left: () => ({ painted: halls.flatMap(({ paint }, i) => (paint.amount > 0 ? [i] : [])), brakes: ride.brakes.size, music: heard.filter((sound) => sound.startsWith("music")).at(-1) }) };
}

test("a paint covers a hall slowly, and one colour never turns into another without leaving first", () => {
  const paint = new HallPaint();
  const [red, green] = [new THREE.Color("#f00"), new THREE.Color("#0f0")];
  const seen: string[] = [];
  const wait = (seconds: number) => {
    for (let time = 0; time < seconds - 1e-6; time += 0.05) paint.update(0.05);
    seen.push(`${paint.color.getHexString()} ${paint.amount.toFixed(1)}`);
  };
  paint.wanted = red;
  wait(PAINT_SECONDS.covers / 2);
  wait(PAINT_SECONDS.covers);
  paint.wanted = green;
  wait(PAINT_SECONDS.leaves / 2);
  wait(PAINT_SECONDS.leaves / 2 + PAINT_SECONDS.covers + 0.1);
  paint.wanted = null;
  wait(PAINT_SECONDS.leaves + 0.1);
  expect(seen).toEqual(["ff0000 0.5", "ff0000 1.0", "ff0000 0.5", "00ff00 1.0", "00ff00 0.0"]);
});

test.each([["at its own pace", {}], ["in the fast gear", { fast: true }], ["while somebody talks", { talks: true }], ["without any motion", { reducedMotion: true }]] as const)("%s, the market is red and then green, and nothing is left of it a little later", async (_, how) => {
  const { rollTo, left } = await rideOf("defi", 19, how);
  const { isSlow, full } = rollTo(27);
  expect({ isSlow, red: full[23], green: full[24]?.slice(-7), left: left() }).toEqual({ isSlow: true, red: "#e0423a", green: "#66dc7e", left: { painted: [], brakes: 0, music: "music 1" } });
});

test("the office is grey until everybody admits to a train, sooner if somebody blows the whistle", async () => {
  const quiet = await rideOf("head", 26);
  const whistled = await rideOf("head", 26);
  const grey = quiet.rollTo(27.1).full;
  whistled.rollTo(27.1);
  for (const room of whistled.rooms) room.whistle();
  const until = ({ rollTo, halls }: typeof quiet) => {
    let hall = 27.1;
    while (halls[27]!.paint.wanted && hall < 29) rollTo((hall += 0.02));
    return hall;
  };
  const [late, soon] = [until(quiet), until(whistled)];
  quiet.rollTo(29);
  expect({ grey, isSooner: soon < late, insideTheHall: late < 27.95, left: quiet.left() }).toEqual({ grey: { 27: "#d4e0d5" }, isSooner: true, insideTheHall: true, left: { painted: [], brakes: 0, music: "music 1" } });
});

test("whoever skips ahead leaves no brake, no silence and no paint behind", async () => {
  const { ride, rollTo, left } = await rideOf("defi", 22);
  rollTo(23.6);
  ride.z = -30 * HALL_LENGTH;
  rollTo(31);
  expect(left()).toEqual({ painted: [], brakes: 0, music: "music 1" });
});

test("there are three rooms, each in a hall that nobody else has", () => {
  const styles = { defi: STYLES.market, head: STYLES.unfinished } as const;
  const wanted = (look: keyof typeof styles, hall: number) => [
    ...jobsFor(look).flatMap((make) => (hall >= make().claims[0] && hall <= make().claims[1] ? ["job"] : [])),
    ...Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === look && fork.hall === hall ? ["fork"] : [])),
    ...[...sightHalls(look), littleHall(look), lyingHall(look), mirrorHall(look)].flatMap((other) => (other === hall ? ["sight or toy"] : [])),
    ...styles[look].keptBays(hall).map(() => "sign"),
  ];
  expect((Object.keys(ROOMS) as (keyof typeof styles)[]).flatMap((look) => roomHalls(look).map((hall) => ({ look, hall, wanted: wanted(look, hall) })))).toEqual([
    { look: "defi", hall: 23, wanted: [] },
    { look: "defi", hall: 24, wanted: [] },
    { look: "head", hall: 27, wanted: [] },
  ]);
});
