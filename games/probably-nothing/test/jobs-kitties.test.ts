import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { jobs } from "../src/play/jobs/kitties.ts";
import { Scales } from "../src/play/machines.ts";
import type { Ride } from "../src/ride/ride.ts";
import { Cats } from "../src/ride/set-pieces-early.ts";
import { ENVELOPES, type Line } from "../src/story/script.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof Scales.load>[0];
  const made = await Scales.load(sounds, 4_680_024);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Lets go of it over a place, as hands would. */
  const drop = (id: string, socket: string) => {
    const grip = made.grips.find((grip) => grip.id === id)!;
    const to = made.sockets.find(({ id }) => id === socket)!;
    if (grip.verb !== "carry" || !grip.enabled || !to.accepts(grip)) return false;
    to.on.attach(grip.object);
    grip.object.position.copy(to.at);
    grip.onDrop(to, new THREE.Vector3());
    return true;
  };
  const now = () => ({ bid: made.bid, heavier: made.heavier, aboard: made.aboard, canTake: made.grips.filter(({ enabled }) => enabled).length });
  return { made, wait, drop, now };
}

test("the envelope gets the last place once it has more buttons than the cat, and not when it has as many", async () => {
  const { made, wait, drop, now } = await machine();
  const seen = [now()];
  made.open();
  for (const id of ["given-1", "given-0"]) {
    drop(id, "envelope");
    wait(1);
    seen.push(now());
  }
  wait(5);
  seen.push(now());
  expect({ seen, isOver: made.isOver }).toEqual({
    seen: [
      { bid: 1, heavier: "cat", aboard: null, canTake: 0 },
      { bid: 2, heavier: null, aboard: null, canTake: 1 },
      { bid: 3, heavier: "envelope", aboard: null, canTake: 0 },
      { bid: 3, heavier: "envelope", aboard: "envelope", canTake: 0 },
    ],
    isOver: true,
  });
});

test("a button on the cat's side slides back, and can be given again", async () => {
  const { made, wait, drop, now } = await machine();
  made.open();
  drop("given-0", "envelope");
  drop("given-1", "cat");
  const seen = [now()];
  wait(2);
  seen.push(now());
  drop("given-1", "envelope");
  seen.push(now());
  expect(seen).toEqual([
    { bid: 2, heavier: "cat", aboard: null, canTake: 0 },
    { bid: 2, heavier: null, aboard: null, canTake: 1 },
    { bid: 3, heavier: "envelope", aboard: null, canTake: 0 },
  ]);
});

test("somebody who goes on without it leaves the box gone, whatever was in the air", async () => {
  const left = async (where: string, after: number) => {
    const { made, wait, drop, now } = await machine();
    made.open();
    drop("given-0", "envelope");
    drop("given-1", where);
    wait(after);
    made.finish();
    wait(1);
    return { ...now(), isOver: made.isOver };
  };
  const gone = { bid: 3, heavier: "envelope", aboard: "envelope", canTake: 0, isOver: true };
  expect([await left("cat", 0.4), await left("cat", 1.1), await left("envelope", 0.6)]).toEqual([gone, gone, gone]);
});

test("a cat on the line gives way to a wagon whose lamp is not on it", () => {
  const cats = new Cats({ parts: [] } as unknown as ConstructorParameters<typeof Cats>[0]);
  const brakes = new Map<string, number>();
  const audio = { read: () => {}, meow: () => {}, scrape: () => {} };
  const ride = { z: 0, fast: false, scene: new THREE.Scene(), brakes, services: { audio, gfx: { reducedMotion: false } }, cart: { lights: () => 0 }, isClaimed: () => false };
  cats.start(ride as unknown as Ride);
  let standing = 0;
  let longest = 0;
  const end = -30 * HALL_LENGTH;
  for (let i = 0; i < 1200 / DT && ride.z > end; i++) {
    cats.update(ride as unknown as Ride, DT);
    const speed = 4 * brakes.get("cats")!;
    ride.z -= speed * DT;
    standing = speed === 0 ? standing + DT : 0;
    longest = Math.max(longest, standing);
  }
  expect({ isThrough: ride.z <= end, standsUnderFiveSeconds: longest < 5 }).toEqual({ isThrough: true, standsUnderFiveSeconds: true });
});

test("gm-9 only wonders about the envelope for somebody who hasn't gone past it yet", async () => {
  const said = await Promise.all([24, 25].map(async (hall) => {
    const lines: Line[] = [];
    const audio = new Proxy({}, { get: () => () => {} });
    const ride = {
      z: -hall * HALL_LENGTH, scene: new THREE.Scene(), hands: { add() {} }, quests: { current: null }, isStanding: false, borrowedLights: [new THREE.PointLight(), new THREE.PointLight()], brakes: new Map(),
      level: { blocks: Array.from({ length: 30 }, () => ({ number: 1 })) }, services: { audio, gfx: { reducedMotion: false }, talk: { say: (said: Line[]) => (lines.push(...said), Promise.resolve()) } },
    };
    const job = jobs[0]!();
    await job.load(ride as unknown as Ride);
    job.update(1 / 30);
    return lines;
  }));
  expect(said).toEqual([[ENVELOPES.kitties!.line], []]);
});
