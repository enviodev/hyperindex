import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import type { TargetKind } from "../shared/types.ts";
import { breathing } from "../src/cabin/dark-breathing.ts";
import { breakLongWords, List, LIST_IN_VIEW, LIST_LETTER, wallInView } from "../src/cabin/dark-list.ts";
import { cueCardLayout } from "../src/world/cue-card.ts";
import { helplineNoticed, isNoticed, nothingNoticed, Noticing, type Noticed, saidToYou, whatHelplineKnows, wrongAnswer } from "../src/story/helpline-has-read-you.ts";
import type { MaskId } from "../src/toys/masks.ts";
import { MASK_IDS } from "../src/toys/where.ts";
import { darkStory } from "../src/story/dark-story.ts";
import { type Line, READ_YOU, STORY, WE_HAVE_LOOKED } from "../src/story/script.ts";

const RIDDEN = ["genesis", "dao", "kitties"];
const nobody = { noticed: null, read: 0, completed: [], answered: [] };

test("the Helpline says something true to anybody, however they got there", () => {
  const curious: Noticed = {
    ...nothingNoticed(true), first: ["Block reward", "Sent 5.04 ETH", "Birth of Kitty #88,624"], read: 212, longest: { label: "Birth of Kitty #88,624", seconds: 9.4 },
    passed: 38, wrongs: 2, wrong: { about: "How many were born?", said: "Count every one" },
  };
  const careful: Noticed = { ...nothingNoticed(true), first: ["Block reward"], read: 90, longest: { label: "Block reward", seconds: 1.6 } };
  const inAHurry: Noticed = { ...nothingNoticed(true), passed: 1204 };
  const known = {
    curious: whatHelplineKnows({ noticed: curious, read: 212, completed: RIDDEN, answered: ["dao"] }),
    careful: whatHelplineKnows({ noticed: careful, read: 90, completed: RIDDEN, answered: ["dao", "kitties"] }),
    inAHurry: whatHelplineKnows({ noticed: inAHurry, read: 0, completed: RIDDEN, answered: ["dao"] }),
    fromBeforeThereWasAList: whatHelplineKnows({ noticed: null, read: 412, completed: RIDDEN, answered: ["dao"] }),
    jumped: whatHelplineKnows(nobody),
  };
  const { first, longest, last } = READ_YOU;
  expect(known).toEqual({
    curious: [
      { said: first.listed, paper: ["1. Block reward", "2. Sent 5.04 ETH", "3. Birth of Kitty #88,624"] },
      { said: longest.listed, paper: ["Birth of Kitty #88,624", "FOR 9 SECONDS."] },
      { said: last.wrong, paper: ["ASKED: How many were born?", "YOU SAID: Count every one", "WRONG 2 TIMES. I'M NOT CROSS."] },
    ],
    careful: [
      { said: first.listed, paper: ["1. Block reward"] },
      { said: longest.listed, paper: ["Block reward", "FOR 2 SECONDS."] },
      { said: last.right, paper: ["2 ANSWERS.", "WRONG ONES: 0."] },
    ],
    inAHurry: [
      { said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] },
      { said: longest.never, paper: ["YOUR LONGEST LOOK:", "NONE."] },
      { said: last.right, paper: ["1 ANSWER.", "WRONG ONES: 0."] },
    ],
    fromBeforeThereWasAList: [
      { said: first.counted, paper: ["412 THINGS.", "I COUNTED TWICE."] },
      { said: longest.older, paper: ["3 RIDES.", "SO MANY."] },
      { said: last.answered, paper: ["1 ANSWER FROM YOU.", "MY FAVOURITE."] },
    ],
    jumped: [
      { said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] },
      { said: longest.unseen, paper: ["RIDES TICKED OFF: 0.", "THINGS LIT: 0."] },
      { said: last.silent, paper: ["QUESTIONS ANSWERED: 0."] },
    ],
  });
});

test("what somebody lit, stayed with and rode past is noticed by its tag, and a halt isn't a long look", () => {
  const thing = (kind: TargetKind, title: string | null, x: number) => ({ data: { kind, label: "", tag: title === null ? null : { title, under: "" } }, read: false, position: new THREE.Vector3(x, 0, 0) });
  const [reward, kitty, permission, failed, sent] = [thing("reward", "Chocolate money", 0), thing("kitty", "Can't catch mice", 1), thing("approval", "The machine says yes", 2), thing("failed", null, 3), thing("eth", "To the moon!", 4)];
  const lit = { x: -1 };
  const ride = { hallIndex: 0, isStanding: false, isPaused: false, tunnel: { halls: [{ records: [reward, kitty] }, { records: [permission, failed] }, { records: [sent] }] }, cart: { lights: ({ x }: THREE.Vector3) => (x === lit.x ? 1 : 0) } };
  const noticed = nothingNoticed(true);
  const noticing = new Noticing({ noticed }, ride);
  const shineOn = (one: typeof reward, seconds: number) => {
    lit.x = one.position.x;
    one.read = true;
    for (let i = 0; i < seconds * 4; i++) noticing.update(0.25);
  };
  shineOn(reward, 0.5);
  shineOn(kitty, 2);
  ride.isStanding = true;
  shineOn(kitty, 30);
  Object.assign(ride, { isStanding: false, hallIndex: 2 });
  shineOn(sent, 1);
  expect(noticed).toEqual({ ...nothingNoticed(true), isWhole: true, first: ["Chocolate money", "Can't catch mice", "To the moon!"], read: 3, longest: { label: "Can't catch mice", seconds: 2 }, passed: 1, wrongs: 0, wrong: null });
});

test("a wrong answer is kept in words that anybody knows", () => {
  const dao = CHAPTERS.find(({ id }) => id === "dao")!;
  const said = [{ contract: 0, event: 1, measure: 0 }, { contract: 0, event: 0, measure: 1 }].map((picks) => wrongAnswer(dao, picks));
  expect(said).toEqual([{ about: "How many votes?", said: "Somebody joined" }, { about: "How many votes?", said: "Count different wallets, once each" }]);
});

test("a list that somebody has written themselves is only read if it could have been ours", () => {
  const lists = [nothingNoticed(true), { ...nothingNoticed(false), longest: { label: "x", seconds: 3 } }, null, 7, {}, { ...nothingNoticed(true), first: [3] }, { ...nothingNoticed(true), passed: -1 }, { ...nothingNoticed(true), wrong: { about: "x" } }, { ...nothingNoticed(true), hands: { squeaks: 1 } }, { ...nothingNoticed(true), hands: null }, { ...nothingNoticed(true), sold: 3 }];
  expect(lists.map(isNoticed)).toEqual([true, true, ...Array.from({ length: 9 }, () => false)]);
});

test("in the dark nobody hears more than three lines without having done something", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {} }), createElement: () => ({}) });
  const noticed: Noticed = { ...nothingNoticed(true), first: ["A cartoon kitten was born"], read: 3, longest: { label: "A cartoon kitten was born", seconds: 4 }, passed: 5, wrongs: 1, wrong: { about: "How many?", said: "One" } };
  const plays = async (heardBefore: string[]) => {
    const [heard, happened] = [new Set(heardBefore), [] as string[]];
    /** Takes any call and does nothing, however deep. */
    const idle = (own: object): never => new Proxy(own, { get: (target, name) => (name in target ? target[name as never] : () => {}), set: () => true }) as never;
    const cabin = { torchHeld: true, console: idle({}) };
    const told = darkStory({
      services: { talk: { busy: false, hush: () => {}, say: async (lines: Line[]) => void happened.push(...lines.map(([, text]) => text)) }, audio: idle({}), gfx: {}, save: { data: { noticed, read: 3, completed: RIDDEN, answered: ["dao"] } } } as never,
      cabin: idle(cabin), room: idle({ list: idle({}) }), hasToldTheWords: false,
      act: async (id) => void happened.push(`(${id})`), onTyped: () => {}, heard: (scene) => heard.has(scene), remember: (scene) => heard.add(scene),
    });
    await vi.runAllTimersAsync();
    await told;
    const runs = happened.join("\n").split(/^\(.*\)$/m).map((run) => run.trim().split("\n").filter(Boolean).length);
    return { did: happened.filter((one) => one.startsWith("(")).join(" "), longest: Math.max(...runs), saidOnlyCopy: happened.includes("Oh. That was my only copy.") };
  };
  const both = { first: await plays([]), tornAlready: await plays(["paper-torn"]) };
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(both).toEqual({
    first: { did: "(lamp) (wire) (phone) (paper) (next) (next) (next) (tear) (stove) (phone) (blanket)", longest: 3, saidOnlyCopy: true },
    tornAlready: { did: "(lamp) (wire) (phone) (phone) (blanket)", longest: 2, saidOnlyCopy: false },
  });
});

test("the lamp is on whatever part of the paper somebody points at", () => {
  const eye = new THREE.Vector3(0.86, 1.29, -0.73);
  const paper = new THREE.Vector3(0.95, 1.1, LIST_IN_VIEW.at.z);
  const at = List.prototype.pointedAt(new THREE.Ray(eye, paper.clone().sub(eye).normalize()));
  expect(at.distanceTo(paper)).toBeCloseTo(0);
});

test("the lettering on the paper is as big as is asked of subtitles, or as a finger's width asks of a phone", () => {
  const letter = ([width, height]: readonly [number, number]) => (LIST_LETTER / wallInView(width / height, cueCardLayout(width, height).takes)) * height;
  expect(([[1280, 720], [1920, 1080], [390, 844]] as const).map((size) => Math.round(letter(size)))).toEqual([36, 54, 26]);
});

test("a word that is longer than the paper is wide goes on in the next line", () => {
  expect(['1. Miner says "Geth/v1.0.0/linux/go1.4.2"', "2. Sent 5.04 ETH", `3. ${"a".repeat(45)}`].map(breakLongWords)).toEqual(['1. Miner says "Geth/v1.0.0/linux/ go1.4.2"', "2. Sent 5.04 ETH", `3. ${"a".repeat(20)} ${"a".repeat(20)} ${"a".repeat(5)}`]);
});

test("a breath comes back to silence, so it can go round, and never clips", () => {
  const samples = breathing(44100);
  const peak = samples.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
  expect({ starts: samples[0], ends: Math.abs(samples.at(-1)!) < 0.001, isLoud: peak > 0.3, isTooLoud: peak > 0.75 }).toEqual({ starts: 0, ends: true, isLoud: true, isTooLoud: false });
});

/** What each of the things that it can say on the telephone claims, for whoever wants to know whether it is so. */
const CLAIMS: readonly { says: RegExp; isTrue: (player: { worn: MaskId | null; noticed: Noticed | null; completed: readonly string[] }) => boolean }[] = [
  { says: /\bnine rides\b/, isTrue: ({ completed }) => completed.length === 9 },
  { says: /\bmany rides\b/, isTrue: ({ completed }) => completed.length > 1 },
  { says: /behind that mask/, isTrue: ({ worn }) => worn !== null && worn !== "me" },
  { says: /didn't even want a mask/, isTrue: ({ worn }) => worn === "me" },
  { says: /look at nearly everything/, isTrue: ({ noticed }) => noticed !== null && noticed.read / (noticed.read + noticed.passed) >= 3 / 4 && noticed.read + noticed.passed >= 20 },
  { says: /looked at you, too/, isTrue: () => true },
];
test("on the telephone the Helpline only says of somebody what is so, and has something for everybody", () => {
  const reads = [[0, 0], [0, 40], [20, 20], [29, 11], [30, 10], [40, 0], [12, 0]] as const;
  const kept = [null, ...[true, false].flatMap((isWhole) => reads.map(([read, passed]) => ({ ...nothingNoticed(isWhole), read, passed })))];
  const players = [...MASK_IDS, null].flatMap((worn) => kept.flatMap((noticed) => [8, 9, 10].map((rides) => ({ worn, noticed, completed: Array.from({ length: rides }, (_, i) => `${i}`) }))));
  const said = players.map((player) => ({ player, text: helplineNoticed(player)[1] }));
  const every = [...Object.values(WE_HAVE_LOOKED.onNineRides), ...Object.values(WE_HAVE_LOOKED.onManyRides)].map(([, text]) => text);
  expect({
    untrue: said.filter(({ player, text }) => CLAIMS.some(({ says, isTrue }) => says.test(text) && !isTrue(player))).map(({ text }) => text),
    unclaimed: every.filter((text) => !CLAIMS.some(({ says }) => says.test(text))),
    neverSaid: every.filter((text) => !said.some((one) => one.text === text)),
    tooLong: every.filter((text) => text.split(/(?<=[.?!]) /).length > 2 || text.split(/(?<=[.?!]) /).some((sentence) => sentence.split(" ").length > 12)),
    // What it reads out in the dark later is news.
    saidAgain: Object.values(READ_YOU).flatMap((lines) => Object.values(lines)).filter(([, text]) => every.some((one) => one.includes(text))).length,
  }).toEqual({ untrue: [], unclaimed: [], neverSaid: [], tooLong: [], saidAgain: 0 });
});

test("of all the calls only the one before the letters is about whoever picks it up, and the rest of it stays", () => {
  const rides = Array.from({ length: 9 }, (_, i) => `${i}`);
  const changed = Object.entries(STORY).flatMap(([id, { call }]) => saidToYou(call, { worn: "me", noticed: null, completed: rides }).flatMap((line, i) => (line === call[i] ? [] : [`${id}: ${line[1]}`])));
  expect(changed).toEqual(["letters: You've been on nine rides now. You didn't even want a mask."]);
});
