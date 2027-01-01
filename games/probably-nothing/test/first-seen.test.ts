// What the Helpline is, is found out behind the steel door. Until then there is only somebody who breathes in the dark.
import { readdirSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RecordedRun } from "../shared/recording.ts";
import type { LevelData } from "../shared/types.ts";
import { BREATH, breathing } from "../src/cabin/dark-breathing.ts";
import { Journey } from "../src/envelope/journey.ts";
import { Kitchen } from "../src/envelope/kitchen.ts";
import { walkingLight } from "../src/ride/endings.ts";
import { everyRecording } from "../src/story/lines.ts";
import { RIDE_NOTES, ROOM_NOTES } from "../src/story/notes.ts";
import { PAGES } from "../src/story/pages.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import { paperOnly } from "./paper-only.ts";
import { eyeAt, onScreen, SCREENS, standAt } from "./shared/at-the-end.ts";

beforeEach(() => {
  paperOnly();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const BEFORE_THE_DOOR = RIDES.slice(0, RIDES.indexOf("head"));

test("nobody sees the computer before the steel door, and every ride that has one is behind it", async () => {
  const seen: Record<string, number> = {};
  for (const look of [...BEFORE_THE_DOOR, "head", "locks"]) {
    const { ride } = await standAt(look);
    let machines = 0;
    ride.scene.traverse(({ name }) => void (machines += Number(name === "the machine")));
    if (machines > 0) seen[look] = machines;
  }
  // Whoever builds one has to say here where.
  const builtIn = (readdirSync(new URL("../src", import.meta.url), { recursive: true }) as string[]).filter((file) => file.endsWith(".ts") && /from "[./]*(?:ride\/)?machine\.ts"/.test(readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")) && !file.startsWith("play/")).sort();
  expect({ seen, builtIn }).toEqual({ seen: { head: 1, locks: 1 }, builtIn: ["ride/endings.ts", "ride/outside.ts"] });
});

/** That the Helpline is a computer, or that one is in the dark: every ride before the door is told and written without. */
const givesAway = (text: string): boolean => /quantum/i.test(text) || (/helpline|\bdark\b|breath/i.test(text) && /computer|machine|robot/i.test(text));
test("nothing that is said or written before the steel door gives it away", () => {
  const upTo = new Set<string>(["cabin", ...BEFORE_THE_DOOR]);
  const runs = Object.entries(JSON.parse(readFileSync(new URL("../public/data/indexers.json", import.meta.url), "utf8")) as Record<string, RecordedRun>);
  const said = everyRecording(Object.fromEntries(runs.map(([id, { frames }]) => [id, frames.at(-1)![3]]))).filter(({ reel }) => upTo.has(reel)).map(({ text }) => text);
  const notes = [...Object.values(ROOM_NOTES), ...BEFORE_THE_DOOR.flatMap((ride) => RIDE_NOTES[ride as keyof typeof RIDE_NOTES].map(({ note }) => note))].map(({ title, text }) => `${title}. ${text}`);
  const pages = BEFORE_THE_DOOR.map((ride) => JSON.stringify(PAGES[ride]));
  const tags = BEFORE_THE_DOOR.flatMap((ride: RideId) => {
    const { blocks } = JSON.parse(readFileSync(new URL(`../public/data/level-${ride}.json`, import.meta.url), "utf8")) as LevelData;
    return blocks.flatMap(({ targets }) => targets.map(({ label, tag }) => `${label}. ${tag?.title}. ${tag?.under}`));
  });
  const all = { said, notes, pages, tags };
  expect({ found: Object.fromEntries(Object.entries(all).map(([where, texts]) => [where, texts.filter(givesAway)])), areThereAny: Object.values(all).every((texts) => texts.length > 5), wouldBeFound: ["The Helpline is a computer.", "QUANTUM COMPUTER"].map(givesAway) }).toEqual({
    found: { said: [], notes: [], pages: [], tags: [] }, areThereAny: true, wouldBeFound: [true, true],
  });
});

/** The most that something changes in a tenth of a second, as a share of all that it ever changes by. */
const suddenness = (values: readonly number[], perTenth: number): number => {
  const range = Math.max(...values) - Math.min(...values);
  return values.reduce((most, value, i) => Math.max(most, Math.abs(value - (values[i - perTenth] ?? value)) / range), 0);
};
/** Seconds between two times that it begins to get lighter, at least. */
const betweenRises = (values: readonly number[], rate: number): number => {
  const starts = values.flatMap((value, i) => (i > 1 && value > values[i - 1]! + 1e-6 && values[i - 1]! <= values[i - 2]! + 1e-6 ? [i / rate] : []));
  return starts.slice(1).reduce((least, at, i) => Math.min(least, at - starts[i]!), Infinity);
};
/** Seconds over which an ear tells how loud something is. */
const EAR = 0.4;
test("in the dark nothing comes suddenly: neither the light nor the breath, however much moves", () => {
  const second = Array.from({ length: 12 * 60 }, (_, i) => i / 60);
  const lights = [false, true].map((isCalm) => {
    const clips = second.map((time) => walkingLight(time, isCalm));
    return [...clips[0]!.map((_, clip) => clips.map((shares) => shares[clip]!)), clips.map((shares) => shares.reduce((sum, share) => sum + share))];
  });
  const rate = 44100, breath = breathing(rate);
  const loud = Array.from({ length: Math.floor(BREATH.seconds * 20) }, (_, i) => {
    const heard = breath.subarray(Math.max(0, (i / 20 - EAR / 2) * rate), (i / 20 + EAR / 2) * rate);
    return Math.sqrt(heard.reduce((sum, sample) => sum + sample ** 2, 0) / heard.length);
  });
  const light = Math.max(...lights.flat().map((values) => suddenness(values, 6)));
  const flashes = Math.min(...lights.flat().map((values) => betweenRises(values, 60)));
  const steadyAfter = Math.max(...lights[1]!.slice(0, 4).map((values) => Math.max(...values.slice(130)) - Math.min(...values.slice(130))));
  expect({ light: light <= 0.1, breath: suddenness(loud, 2) <= 0.1, slowEnough: flashes >= 1, steadyAfter }).toEqual({ light: true, breath: true, slowEnough: true, steadyAfter: 0 });
});

test("the first breath is heard before anybody speaks of it, the card on the bars moves with it, and all of the card is in every picture", async () => {
  const degrees = async (isCalm: boolean) => {
    const place = await standAt("letters", { isCalm });
    const card = place.ride.scene.getObjectByName("a card on the bars")!;
    const seen = Object.fromEntries(Object.entries(SCREENS).map(([name, size]) => [name, onScreen(eyeAt(place, size), card, size).isInside]));
    let isOver = false;
    void place.ending.arrive(place.ride).then(() => (isOver = true));
    const tilts: number[] = [];
    let heardAtFirstWord = 0;
    await place.run(5, () => {
      tilts.push(THREE.MathUtils.radToDeg(card.rotation.x));
      if (place.said.length === 0) heardAtFirstWord = place.loudness;
    });
    await place.run(3);
    place.ending.dispose?.();
    return { seen, swings: Math.round(Math.max(...tilts) - Math.min(...tilts)), isHeardFirst: heardAtFirstWord > 0.1, said: place.said.map(({ text }) => text), isOver };
  };
  const [moving, calm] = [await degrees(false), await degrees(true)];
  const same = { seen: { computer: true, phone: true, "phone on its side": true }, isHeardFirst: true, said: ["Something in there is breathing. Let's go home."], isOver: true };
  expect({ moving: { ...moving, swings: moving.swings >= 5 }, calm }).toEqual({ moving: { ...same, swings: true }, calm: { ...same, swings: 0 } });
});

test("whoever breathes behind the steel door stops at once when it opens", async () => {
  const place = await standAt("head");
  void place.ending.arrive(place.ride);
  await place.run(4);
  const before = place.loudness;
  place.ride.spots[0]!.light();
  await place.run(0.2);
  expect({ isHeard: before > 0.1, isQuiet: place.loudness < before * 0.05 }).toEqual({ isHeard: true, isQuiet: true });
});

test("whoever goes home before an ending is over hears no more of it there, and nothing waits for them for ever", async () => {
  const kitchens: Record<string, () => Kitchen> = { kitchen: () => new Kitchen(new Journey()), "kitchen with an empty envelope": () => new Kitchen(Object.assign(new Journey(), { inEnvelope: 0 })) };
  const leaves = async (look: string, after: number) => {
    const { ending, ride, talk, said, run } = await standAt(kitchens[look]?.() ?? look);
    void ending.arrive(ride);
    await run(after);
    const before = said.length;
    talk.hush();
    ending.dispose?.();
    ending.update = () => {};
    await run(10);
    return { look, after, saidLater: said.slice(before).map(({ text }) => text), waiting: vi.getTimerCount() };
  };
  const left: Awaited<ReturnType<typeof leaves>>[] = [];
  for (const [look, after] of [["letters", 1], ["letters", 3], ["head", 3], ["locks", 0.5], ["locks", 3], ["locks", 12], ["kitchen", 1], ["kitchen", 2.5], ["kitchen", 4], ["kitchen with an empty envelope", 3]] as const) left.push(await leaves(look, after));
  expect(left.filter(({ saidLater, waiting }) => saidLater.length > 0 || waiting > 0)).toEqual([]);
});
test("whatever waits on a ride or in a tale does it in `Waits`, which ends with the place", () => {
  const byThemselves = ["ride", "envelope"].flatMap((folder) => (readdirSync(new URL(`../src/${folder}`, import.meta.url), { recursive: true }) as string[]).filter((file) => file.endsWith(".ts") && readFileSync(new URL(`../src/${folder}/${file}`, import.meta.url), "utf8").includes("setTimeout")).map((file) => `${folder}/${file}`));
  expect(byThemselves).toEqual(["ride/waits.ts"]);
});
