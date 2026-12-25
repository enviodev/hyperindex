import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { jobs } from "../src/play/jobs/kitties.ts";
import { SixPlaces } from "../src/play/machines.ts";
import type { Ride } from "../src/ride/ride.ts";
import { Cats } from "../src/ride/set-pieces-early.ts";
import { ENVELOPES, type Line } from "../src/story/script.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof SixPlaces.load>[0];
  const made = await SixPlaces.load(sounds, 4_680_024);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Puts the next button under the envelope, as hands would. */
  const pay = () => {
    const { grip, to } = made.next!;
    if (grip.verb !== "carry" || !to.accepts(grip)) return;
    to.on.attach(grip.object);
    grip.object.position.copy(to.at);
    grip.onDrop(to, new THREE.Vector3());
  };
  const now = () => ({ bid: made.bid, aboard: made.aboard, canPay: made.next !== null });
  return { made, wait, pay, now };
}

test("the envelope gets the last place once it pays more than the cat in it, and not when it pays as much", async () => {
  const { made, wait, pay, now } = await machine();
  const seen = [now()];
  made.open();
  wait(3);
  seen.push(now());
  pay();
  wait(2);
  seen.push(now());
  pay();
  wait(2);
  seen.push(now());
  wait(4);
  expect({ seen, isOver: made.isOver }).toEqual({
    seen: [
      { bid: 1, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3"], canPay: false },
      { bid: 1, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "cat 2"], canPay: true },
      { bid: 2, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "cat 2"], canPay: true },
      { bid: 3, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "envelope 3"], canPay: false },
    ],
    isOver: true,
  });
});

test("somebody who goes on without it leaves the box gone, whatever was in the air", async () => {
  const left = async (after: number) => {
    const { made, wait, now } = await machine();
    made.open();
    wait(after);
    made.finish();
    wait(1);
    return { ...now(), isOver: made.isOver };
  };
  const gone = { bid: 3, aboard: ["cat 5", "cat 4", "cat 4", "cat 3", "cat 3", "envelope 3"], canPay: false, isOver: true };
  expect([await left(0.4), await left(1.2), await left(3)]).toEqual([gone, gone, gone]);
});

test("a cat on the line gives way to a wagon whose lamp is not on it", () => {
  const cats = new Cats({ parts: [] } as unknown as ConstructorParameters<typeof Cats>[0]);
  const brakes = new Map<string, number>();
  const audio = { read: () => {}, meow: () => {}, scrape: () => {} };
  const ride = { z: 0, fast: false, scene: new THREE.Scene(), brakes, services: { audio }, cart: { lights: () => 0 }, isClaimed: () => false };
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
