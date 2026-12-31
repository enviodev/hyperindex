// What a scene beside the line does again and again is never quite the same twice, and what is heard stays with what is seen.
import { afterEach, expect, test, vi } from "vitest";
import type { Lap, Laps } from "../src/ride/sights/laps.ts";
import { eachScene } from "./every-scene.ts";
import { asOnItsRide, type Moment, momentOf, movedBetween, poseAt } from "./scene-motion.ts";
import { nameOf, type Shown } from "./scenes-at-moments.ts";

/** Every table of laps that a scene has asked for, whether it looks if something goes wrong, and what it is told instead. */
const told = vi.hoisted(() => ({ asked: new Map<string, unknown>(), readsFumbles: false, instead: null as null | ((time: number, laps: unknown) => unknown) }));
vi.mock("../src/ride/sights/laps.ts", async (original) => {
  const real = await original<typeof import("../src/ride/sights/laps.ts")>();
  const lapAt = (time: number, laps: Laps): Lap => {
    told.asked.set(`${laps.seed} ${laps.every}`, laps);
    const lap = (told.instead?.(time, laps) ?? real.lapAt(time, laps)) as Lap;
    return { part: lap.part, lap: lap.lap, get isFumble() { told.readsFumbles = true; return lap.isFumble; } };
  };
  return { ...real, lapAt };
});
const { lapAt, lapNumber } = await vi.importActual<typeof import("../src/ride/sights/laps.ts")>("../src/ride/sights/laps.ts");
afterEach(() => void (told.instead = null));

function lapsOf(scene: Shown): Laps[] {
  momentOf(scene, 0);
  told.asked.clear();
  told.readsFumbles = false;
  for (let time = 0; time < 6; time += 0.2) poseAt(scene, time);
  return [...told.asked.values()] as Laps[];
}

test("a second is always in the same lap, the second lap follows at once, and nothing goes wrong in the first one or twice in a row", () => {
  const wrong: string[] = [];
  for (const seed of ["one", "two", "three", "four", "five"]) {
    const laps = { every: 2.6, seed };
    const [forwards, backwards] = [Array.from({ length: 4000 }, (_, i) => lapAt(i / 10, laps)), Array.from({ length: 4000 }, (_, i) => lapAt((3999 - i) / 10, laps)).reverse()];
    if (JSON.stringify(forwards) !== JSON.stringify(backwards)) wrong.push(`${seed}: a second is in two laps`);
    const all = Array.from({ length: 120 }, (_, i) => lapNumber(i, laps));
    const first = all.findIndex(({ isFumble }) => isFumble);
    if (all[1]!.begins !== 2.6) wrong.push(`${seed}: the second lap waits`);
    if (first < 2 || first > 3) wrong.push(`${seed}: the first fumble is in lap ${first}`);
    if (all.some(({ isFumble }, i) => isFumble && all[i + 1]?.isFumble)) wrong.push(`${seed}: two fumbles in a row`);
    const often = all.filter(({ isFumble }) => isFumble).length / all.length;
    if (often < 0.1 || often > 0.3) wrong.push(`${seed}: a fumble in ${often.toFixed(2)} of the laps`);
    for (const [i, { begins, isFumble }] of all.entries()) {
      const { part, lap, isFumble: isOne } = lapAt(begins + 1e-6, laps);
      if (part > 1e-5 || lap !== i || isOne !== isFumble) wrong.push(`${seed}: lap ${i} isn't where it is said to be`);
    }
  }
  expect(wrong).toEqual([]);
});

test("the first round goes as it is meant to, with nothing added to it", { timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  let many = 0;
  await eachScene((scene) => {
    scene.goTo(0);
    const every = Math.min(...lapsOf(scene).map((laps) => laps.every));
    if (every === Infinity) return;
    many++;
    for (let time = 0; time < every; time += 1 / 15) {
      told.instead = null;
      const now = momentOf(scene, time);
      told.instead = (seconds, laps) => ({ part: seconds % (laps as Laps).every, lap: 0, isFumble: false });
      const plain = momentOf(scene, time);
      if (now.size !== plain.size || [...movedBetween(plain, now).values()].some((metres) => metres > 1e-9)) wrong.push(`${nameOf(scene)} at ${time.toFixed(1)} s`);
    }
    told.instead = null;
  });
  expect({ wrong, many: many > 25 }).toEqual({ wrong: [], many: true });
});

/** Metres that something has to be apart, pictures in a second, seconds that are watched, seconds from one picture to the one that is compared with it, and the share of all pictures. */
const DIFFERS = { by: 0.06, pictures: 30, watched: 60, shifts: { least: 0.4, most: 30 }, share: 0.04 };
/** Metres that something in a scene goes at least, for anybody to notice that it comes round. */
const REACHES = 0.5;
/** In files that others own, and still like a clock. Whatever is repaired has to go from here: the test says so. */
const OWED: readonly string[] = ["jpegs 7 left", "jpegs 7 right", "letters 6 right", "letters 7 left", "head 10 left", "head 5 left", "locks 2 left", "morning 1 right", "morning 4 left", "envelope halt 7 left"];
/** Where all ends are, in one row, or somewhere else altogether if they aren't there. */
function rowOf(moment: Moment, places: ReadonlyMap<string, number>): Float32Array {
  const row = new Float32Array(places.size * 18).fill(-99);
  for (const [key, { ends, size }] of moment) if (size > 0.01) for (const [i, { x, y, z }] of ends.entries()) row.set([x, y, z], places.get(key)! * 18 + i * 3);
  return row;
}
function isApart(one: Float32Array, other: Float32Array): boolean {
  for (let i = 0; i < one.length; i++) if (Math.abs(one[i]! - other[i]!) > DIFFERS.by) return true;
  return false;
}
/** The shift by which the most pictures are the same, and the share of them that isn't. Null if hardly anything goes anywhere. */
function likeAClock(scene: Shown): { shift: number; share: number } | null {
  const moments = Array.from({ length: DIFFERS.pictures * DIFFERS.watched }, (_, i) => momentOf(scene, i / DIFFERS.pictures));
  const places = new Map([...new Set(moments.flatMap((moment) => [...moment.keys()]))].map((key, i) => [key, i]));
  const rows = moments.map((moment) => rowOf(moment, places));
  let reach = 0;
  for (let i = 0; i < places.size * 18; i++) {
    const all = rows.map((row) => row[i]!).filter((at) => at !== -99);
    reach = Math.max(reach, Math.max(...all) - Math.min(...all));
  }
  if (reach < REACHES) return null;
  let worst = { shift: 0, share: 1 };
  for (let shift = DIFFERS.shifts.least * DIFFERS.pictures; shift <= DIFFERS.shifts.most * DIFFERS.pictures; shift++) {
    const many = rows.length - shift;
    const enough = Math.ceil(many * Math.min(worst.share, 0.5));
    let apart = 0;
    for (let i = 0; i < many && apart < enough; i++) apart += Number(isApart(rows[i]!, rows[i + shift]!));
    if (apart / many < worst.share) worst = { shift: shift / DIFFERS.pictures, share: apart / many };
  }
  return worst;
}
test("whoever stands before a scene never sees the same again after a while, whatever while that is", { timeout: 100_000 }, async () => {
  const found = new Map<string, string>();
  let many = 0;
  await eachScene((scene) => {
    scene.goTo(0);
    const worst = likeAClock(scene);
    if (!worst) return;
    many++;
    if (worst.share < DIFFERS.share) found.set(nameOf(scene), `after ${worst.shift.toFixed(2)} s only ${(worst.share * 100).toFixed(1)}% of the pictures are different`);
  });
  expect({ wrong: [...[...found].filter(([scene]) => !OWED.includes(scene)).map(([scene, says]) => `${scene}: ${says}`), ...OWED.filter((scene) => !found.has(scene)).map((scene) => `${scene} is repaired: take it out of \`OWED\``)], many: many > 25 }).toEqual({ wrong: [], many: true });
});

const PICTURE = 1 / 60;
/** What is heard of something that goes on while its scene rests. */
const OWN_CLOCK: Readonly<Record<string, string>> = { "locks 2 right: tock": "they are on the points of their feet all the time" };
interface Heard {
  what: string;
  part: number;
  isFumble: boolean;
}
test("whatever is heard is heard at the same moment of its lap, to one picture, however long the scene has rested", { timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  let many = 0;
  await eachScene((scene) => {
    scene.goTo(0);
    const tables = lapsOf(scene);
    const { plan, seed } = scene.sight as unknown as { plan?: { sounds?: (audio: unknown, before: number, time: number, seed: string) => void }; seed: string };
    if (!plan?.sounds || !tables.length || OWED.includes(nameOf(scene))) return;
    const heard: { what: string; at: number }[] = [];
    let now = 0;
    const audio = new Proxy({}, { get: (_, what) => () => void heard.push({ what: String(what), at: now }) });
    for (let i = 1; i < 60 / PICTURE; i++) {
      now = i * PICTURE;
      plan.sounds(audio, (i - 1) * PICTURE, now, seed);
    }
    for (const what of new Set(heard.map((one) => one.what))) {
      if (`${nameOf(scene)}: ${what}` in OWN_CLOCK) continue;
      many++;
      const times = heard.filter((one) => one.what === what).map(({ at }) => at);
      const apart = tables.map((laps) => {
        const all = times.map((at): Heard => ({ what, ...lapAt(at, laps) }));
        return Math.max(...[false, true].map((isFumble) => {
          const parts = all.filter((one) => one.isFumble === isFumble).map(({ part }) => part);
          return parts.length ? Math.max(...parts) - Math.min(...parts) : 0;
        }));
      });
      if (Math.min(...apart) > PICTURE + 1e-6) wrong.push(`${nameOf(scene)}: ${what} up to ${Math.min(...apart).toFixed(2)} s apart`);
    }
  });
  expect({ wrong, many: many > 15 }).toEqual({ wrong: [], many: true });
});

/** Metres that something is somewhere else than usual, and seconds within which most of those who stop see it. */
const FUMBLES = { apart: 0.12, seenWithin: 20, share: 0.8 };
/** Where people have lost what they had, nothing is clumsy. */
const QUIET = ["peg", "halt", "weekend", "letters", "locks"];
test("when something nearly goes wrong one sees it, most of those who stop do, and where it is quiet nothing does", { timeout: 60_000 }, async () => {
  const wrong: string[] = [];
  const fumbles: string[] = [];
  let seen = 0;
  await eachScene((scene) => {
    scene.goTo(0);
    const tables = lapsOf(scene);
    if (!told.readsFumbles) return;
    const name = nameOf(scene);
    fumbles.push(name);
    const [laps] = tables as [Laps];
    const at = (isFumble: boolean, part: number) => {
      told.instead = () => ({ part, lap: 2, isFumble });
      return momentOf(scene, laps.every * 2 + part);
    };
    let part = 0;
    while (part < laps.every && Math.max(...movedBetween(at(false, part), at(true, part)).values()) < FUMBLES.apart) part += 1 / 30;
    told.instead = null;
    if (part >= laps.every) wrong.push(`${name}: it is nearly where it usually is`);
    if (QUIET.some((look) => scene.look.endsWith(look))) wrong.push(`${name} is on a quiet ride`);
    asOnItsRide(scene);
    const nth = [0, 1, 2, 3].find((lap) => lapNumber(lap, laps).isFumble)!;
    seen += Number(lapNumber(nth, laps).begins + part <= FUMBLES.seenWithin);
  });
  expect({ wrong, many: fumbles.length >= 10, areSeen: seen / fumbles.length >= FUMBLES.share }).toEqual({ wrong: [], many: true, areSeen: true });
});
