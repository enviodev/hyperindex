import * as THREE from "three";
import { expect, test } from "vitest";
import { type Breath, HeldBreath, heldBreath, HOLDS_ITS_BREATH, KEEPS, risesAt } from "../../src/ride/held-breath.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { openWorld, PICTURE, SCREENS } from "../model/world.ts";
import { LightOnPaper, lightOf, lstarOf } from "./lens-on-paper.ts";

// In the hall where the notebook works another way without ever having been switched off, the lamps hold their breath and nobody is ever in the dark.

const STEP = 1 / 60;
const [HALLS, SECONDS] = [10, 20];
/** Out of 100. A hall whose lamp is on is not to get darker than one that nobody has lit, which half of every ride is ridden through, and an unlit one only a little. */
const DARKER = { lit: 0.5, unlit: 2.5 } as const;
/** A line that begins after a second and takes so long, for whoever wants less motion too, with somebody who stays and somebody who goes on in the middle of it. */
const TIMES = [0, 2, 5, 8, 30].flatMap((line) => [false, true].flatMap((isStill) => [null, 0, 1, 4, 7].map((goesOnAt) => ({ line, isStill, goesOnAt }))));

/** The share of every hall in every picture. */
function shares({ line, isStill, goesOnAt }: (typeof TIMES)[number]): number[][] {
  const breath = new HeldBreath({ halls: HALLS, isStill });
  return Array.from({ length: SECONDS / STEP }, (_, i) => {
    const now = i * STEP;
    breath.update(STEP, { speaks: now >= 1 && now < 1 + line, goesOn: goesOnAt !== null && now >= goesOnAt });
    return Array.from({ length: HALLS }, (_, hall) => breath.at(hall));
  });
}
test("the lamps go down once and up once, softly, and end where they were", () => {
  const wrong = TIMES.flatMap((times) => {
    const all = shares(times), { isStill, goesOnAt } = times;
    return Array.from({ length: HALLS }, (_, hall) => all.map((pictures) => pictures[hall]!)).flatMap((share, hall) => {
      const steps = share.slice(1).map((now, i) => now - share[i]!).filter((step) => Math.abs(step) > 1e-9);
      const turns = steps.slice(1).filter((step, i) => Math.sign(step) !== Math.sign(steps[i]!)).length;
      const longest = (isStill ? 3 + 8 + 3 : 2.5 + 8 + 1.4 + 0.35 * Math.abs(hall - HOLDS_ITS_BREATH)) + STEP, over = share.findLastIndex((now) => now < 1) * STEP;
      const isRight = share.at(-1) === 1 && turns <= 1 && over <= longest && Math.min(...share) >= (hall === HOLDS_ITS_BREATH ? KEEPS.here : KEEPS.elsewhere) - 1e-9 && Math.max(...steps.map(Math.abs)) / STEP < 1.3;
      // Whoever waits sees all of it.
      const isWhole = goesOnAt !== null || Math.min(...share) < (hall === HOLDS_ITS_BREATH ? 0.46 : 0.31);
      return isRight && isWhole ? [] : [{ ...times, hall, turns, over, end: share.at(-1) }];
    });
  });
  expect(wrong).toEqual([]);
});
test("no lamp comes up while somebody still speaks, unless they go on for ever", () => {
  const rises = [2, 5, 8, 30].map((line) => shares({ line, isStill: false, goesOnAt: null }).findIndex((halls, i) => i * STEP > 3 && halls[HOLDS_ITS_BREATH]! > KEEPS.here) * STEP);
  // The line begins after a second. They stay down for 2 s at least and 8 s at most, and are down after 2.5 s.
  expect(rises.map((second) => Math.round(second * 10) / 10)).toEqual([4.5, 6, 9, 10.5]);
});
test("they wait for the last word, but not for ever, and hall after hall comes up again", () => {
  const breath = (lineEndedAt: number | null, since = 0): Breath => ({ since, lineEndedAt, letGoAt: null, isStill: false });
  expect({ rises: [null, 1, 7, 30].map((ended) => risesAt(breath(ended))), after: [6, 7, 8].map((hall) => Number(heldBreath(breath(null, 6.2), hall).toFixed(2))) }).toEqual({ rises: [5.5, 4.5, 7, 10.5], after: [0.73, 0.41, 0.3] });
});

/** The merge from the hall before to the hall after, with what was heard and what the lamps were. */
async function ride({ isJobDone, isStill, isFast = false }: { isJobDone: boolean; isStill: boolean; isFast?: boolean }) {
  const size = { ...SCREENS.computer, isStill }, world = await openWorld({ size });
  world.startAgain({ size });
  const merge = await world.ride("merge");
  const rigs = merge.setPiece as unknown as { off: boolean };
  merge.skipTo(5);
  if (isJobDone) {
    // Somebody has just pushed the battery up to the lamp.
    Object.defineProperty(merge.quests, "current", { configurable: true, value: { job: { id: "merge-engine", stopAt: null }, step: { id: "see" } } });
    for (let i = 0; i < 5 / PICTURE; i++) merge.setPiece.update!(merge, PICTURE);
    Reflect.deleteProperty(merge.quests, "current");
  }
  merge.skipTo(6);
  // Somebody has lit this one long ago.
  const lit = merge.tunnel.halls[HOLDS_ITS_BREATH]!;
  merge.tunnel.switchOn(lit);
  Object.assign(lit, { level: lit.goal, since: 60 });
  if (isFast) Object.defineProperty(merge, "fast", { get: () => true });
  const from = world.sounds.length;
  const heard: string[] = [], colors: string[] = [], swaps: boolean[] = [rigs.off];
  const breaths: number[] = [];
  let lowest = Infinity, atSwap: number | null = null, goesOut = false;
  const levels = merge.tunnel.halls.map(({ level }) => level);
  const count = (list: string[], now: string) => void (list.at(-1) !== now && list.push(now));
  await world.step(merge, 20, () => {
    const { tunnel } = merge;
    breaths.push(tunnel.breath?.(HOLDS_ITS_BREATH) ?? 1);
    count(colors, tunnel.halls[7]!.lit ? tunnel.halls[7]!.color.getHexString() : "out");
    if (rigs.off !== swaps.at(-1)) [swaps[swaps.length], atSwap] = [rigs.off, Number(breaths.at(-1)!.toFixed(2))];
    lowest = Math.min(lowest, breaths.at(-1)!);
    // One that is on only turns white. If it was switched on anew it would begin in the dark.
    for (const { index, level } of tunnel.halls) {
      goesOut ||= level < levels[index]! - 0.2;
      levels[index] = level;
    }
  });
  heard.push(...world.sounds.slice(from).filter(({ name, given }) => (name === "play" && given[0] === "bright") || name === "powerDown").map(({ name }) => name));
  const spoken = world.spoken.map(({ line }) => line[1]).filter((line) => line.includes("Nobody dares"));
  const isOver = merge.tunnel.breath === null;
  merge.dispose();
  return { heard, colors, swaps, atSwap, goesOut, lowest, end: breaths.at(-1), isOver, spoken: spoken.length };
}
test("the machines go to sleep once, at the darkest moment, with one song and one new colour", { timeout: 120_000 }, async () => {
  const told = [];
  for (const isStill of [false, true]) for (const isJobDone of [false, true]) {
    const { heard, colors, swaps, atSwap, goesOut, lowest, end, isOver, spoken } = await ride({ isJobDone, isStill });
    told.push({ isJobDone, heard, lamps: colors, swaps, atSwap, goesOut, lowest: Number(lowest.toFixed(2)), end, isOver, spoken });
  }
  const once = { isJobDone: false, heard: ["play"], lamps: ["out", "fff0d8"], swaps: [false, true], atSwap: 0.45, goesOut: false, lowest: 0.45, end: 1, isOver: true, spoken: 1 };
  const already = { ...once, isJobDone: true, heard: [], lamps: ["fff0d8"], swaps: [true], atSwap: null };
  expect(told).toEqual([once, already, once, already]);
});
test("a wagon in a hurry changes everything too, and no lamp goes down for it", { timeout: 60_000 }, async () => {
  const { heard, swaps, lowest } = await ride({ isJobDone: false, isStill: false, isFast: true });
  expect({ heard, swaps, lowest }).toEqual({ heard: ["play"], swaps: [false, true], lowest: 1 });
});

test("the machines stay where they are once a plant stands between two of them", async () => {
  const world = await openWorld();
  world.startAgain({});
  const merge = await world.ride("merge"), rigs = merge.setPiece as unknown as { digging: { group: THREE.Group }; arrange(ride: unknown): void };
  const count = () => ((rigs.arrange(merge), rigs.digging.group.children[0] as THREE.InstancedMesh)).count;
  const before = count(), usual = merge.isClaimed.bind(merge);
  merge.isClaimed = (hall, side) => usual(hall, side) || (hall === 1 && side === -1);
  const after = count();
  merge.dispose();
  expect({ some: before > 0, after }).toEqual({ some: true, after: before });
});

test("no lamp takes the light with it: a hall is never darker than one that nobody has lit yet", { timeout: 60_000 }, async () => {
  const size = { ...SCREENS.computer, isStill: true }, world = await openWorld({ size });
  world.startAgain({ size });
  const merge = await world.ride("merge"), { tunnel } = merge;
  /** How bright a wall beside the wagon is, where nothing else shines on it. */
  const wall = (hall: number, isLit: boolean, share: number): number => {
    // As dim as a lamp ever is there: those before it had the machines to feed.
    for (const one of tunnel.halls) one.level = isLit ? (one.index < HOLDS_ITS_BREATH ? 0.7 : 0.9) : 0;
    tunnel.breath = (index) => (index === HOLDS_ITS_BREATH ? Math.max(share, KEEPS.here) : share);
    const z = -hall * HALL_LENGTH - 2, eye = new THREE.Vector3(0, 1.55, z);
    tunnel.update(0, z);
    merge.daylight.setTime("merge");
    merge.daylight.update(0, z, merge.camera);
    return Math.min(...[0.7, 1.5, 2.4].map((y) => lstarOf(LightOnPaper.of(merge, new THREE.Vector3(0, -1, 0)).seen({ paint: lightOf(tunnel.style.bounce.walls), at: new THREE.Vector3(-tunnel.style.wall, y, z - 4), normal: new THREE.Vector3(1, 0, 0), eye }))));
  };
  const loses = [5, 6, 7].map((hall) => {
    const usual = wall(hall, false, 1);
    return { hall, lit: usual - wall(hall, true, KEEPS.elsewhere), unlit: usual - wall(hall, false, KEEPS.elsewhere) };
  });
  merge.dispose();
  expect(loses.filter(({ lit, unlit }) => lit > DARKER.lit || unlit > DARKER.unlit)).toEqual([]);
});
