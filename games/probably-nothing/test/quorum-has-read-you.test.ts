import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { CHAPTERS } from "../shared/chapters.ts";
import type { TargetKind } from "../shared/types.ts";
import { breathing } from "../src/cabin/dark-breathing.ts";
import { breakLongWords, List, LIST_IN_VIEW, LIST_LETTER, wallInView } from "../src/cabin/dark-list.ts";
import { cueCardLayout } from "../src/world/cue-card.ts";
import { isNoticed, nothingNoticed, Noticing, type Noticed, whatQuorumKnows, wrongAnswer } from "../src/story/quorum-has-read-you.ts";
import { darkStory } from "../src/story/dark-story.ts";
import { type Line, READ_YOU } from "../src/story/script.ts";

const RIDDEN = ["genesis", "dao", "kitties"];
const nobody = { noticed: null, read: 0, completed: [], answered: [] };

test("Quorum says something true to anybody, however they got there", () => {
  const curious: Noticed = {
    isWhole: true, first: ["Block reward", "Sent 5.04 ETH", "Birth of Kitty #88,624"], read: 212, longest: { label: "Birth of Kitty #88,624", seconds: 9.4 },
    passed: 38, passedLast: "Swap on Uniswap V2", wrongs: 2, wrong: { about: "How many were born?", said: "Count every one" },
  };
  const careful: Noticed = { ...nothingNoticed(true), first: ["Block reward"], read: 90, longest: { label: "Block reward", seconds: 1.6 } };
  const inAHurry: Noticed = { ...nothingNoticed(true), passed: 1204, passedLast: "Deployed 0x0ba9…4cd4. Unaudited" };
  const known = {
    curious: whatQuorumKnows({ noticed: curious, read: 212, completed: RIDDEN, answered: ["dao"] }),
    careful: whatQuorumKnows({ noticed: careful, read: 90, completed: RIDDEN, answered: ["dao", "kitties"] }),
    inAHurry: whatQuorumKnows({ noticed: inAHurry, read: 0, completed: RIDDEN, answered: ["dao"] }),
    fromBeforeThereWasAList: whatQuorumKnows({ noticed: null, read: 412, completed: RIDDEN, answered: ["dao"] }),
    jumped: whatQuorumKnows(nobody),
  };
  const { first, longest, passed, last } = READ_YOU;
  expect(known).toEqual({
    curious: [
      { said: first.listed, paper: ["1. Block reward", "2. Sent 5.04 ETH", "3. Birth of Kitty #88,624"] },
      { said: longest.listed, paper: ["Birth of Kitty #88,624", "FOR 9 SECONDS."] },
      { said: passed.some, paper: ["38 THINGS.", "ONE WAS: Swap on Uniswap V2"] },
      { said: last.wrong, paper: ["ASKED: How many were born?", "YOU SAID: Count every one", "WRONG 2 TIMES. I'M NOT CROSS."] },
    ],
    careful: [
      { said: first.listed, paper: ["1. Block reward"] },
      { said: longest.listed, paper: ["Block reward", "FOR 2 SECONDS."] },
      { said: passed.none, paper: ["THINGS MISSED: 0.", "YOU MAY BLINK."] },
      { said: last.right, paper: ["2 ANSWERS.", "WRONG ONES: 0."] },
    ],
    inAHurry: [
      { said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] },
      { said: longest.never, paper: ["YOUR LONGEST LOOK:", "NONE."] },
      { said: passed.some, paper: ["1,204 THINGS.", "ONE WAS: Deployed 0x0ba9…4cd4. Unaudited"] },
      { said: last.right, paper: ["1 ANSWER.", "WRONG ONES: 0."] },
    ],
    fromBeforeThereWasAList: [
      { said: first.counted, paper: ["412 THINGS.", "I COUNTED TWICE."] },
      { said: longest.older, paper: ["3 RIDES.", "NOBODY MADE YOU."] },
      { said: last.answered, paper: ["1 ANSWER FROM YOU.", "VOTES FROM ANYBODY: 0."] },
    ],
    jumped: [
      { said: first.nothing, paper: ["1. NOTHING.", "END OF LIST."] },
      { said: longest.unseen, paper: ["RIDES TICKED OFF: 0.", "THINGS LIT: 0."] },
      { said: last.silent, paper: ["QUESTIONS ANSWERED: 0."] },
    ],
  });
});

test("what somebody lit, stayed with and rode past is noticed, and a halt isn't a long look", () => {
  const thing = (kind: TargetKind, label: string, x: number) => ({ data: { kind, label }, read: false, position: new THREE.Vector3(x, 0, 0) });
  const [reward, kitty, permission, failed, sent] = [thing("reward", 'Block reward. Miner says "Geth/v1.0.0/linux/go1.4.2"', 0), thing("kitty", "Birth of Kitty #88,624", 1), thing("approval", "Approved unlimited 0x0ba4…a2e5. To a stranger.", 2), thing("failed", "Reverted", 3), thing("eth", "Sent 5.04 ETH", 4)];
  const lit = { x: -1 };
  const ride = { hallIndex: 0, isStanding: false, braked: false, tunnel: { halls: [{ records: [reward, kitty] }, { records: [permission, failed] }, { records: [sent] }] }, cart: { lights: ({ x }: THREE.Vector3) => (x === lit.x ? 1 : 0) } };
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
  expect(noticed).toEqual({ isWhole: true, first: ["Wages for making a block", "A cartoon kitten was born, #88,624", "Somebody sent somebody money, 5.04 ETH"], read: 3, longest: { label: "A cartoon kitten was born, #88,624", seconds: 2 }, passed: 2, passedLast: "Permission to take somebody's coins", wrongs: 0, wrong: null });
});

test("a wrong answer is kept in words that anybody knows", () => {
  const dao = CHAPTERS.find(({ id }) => id === "dao")!;
  const said = [{ contract: 0, event: 1, measure: 0 }, { contract: 0, event: 0, measure: 1 }].map((picks) => wrongAnswer(dao, picks));
  expect(said).toEqual([{ about: "How many votes did it ever get?", said: "Somebody put money in and joined the club" }, { about: "How many votes did it ever get?", said: "Count different wallets, once each" }]);
});

test("a list that somebody has written themselves is only read if it could have been ours", () => {
  const lists = [nothingNoticed(true), { ...nothingNoticed(false), longest: { label: "x", seconds: 3 } }, null, 7, {}, { ...nothingNoticed(true), first: [3] }, { ...nothingNoticed(true), passed: -1 }, { ...nothingNoticed(true), wrong: { about: "x" } }];
  expect(lists.map(isNoticed)).toEqual([true, true, false, false, false, false, false, false]);
});

test("in the dark nobody hears more than three lines without having done something", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {} }), createElement: () => ({}) });
  const noticed: Noticed = { ...nothingNoticed(true), first: ["A cartoon kitten was born"], read: 3, longest: { label: "A cartoon kitten was born", seconds: 4 }, passed: 5, passedLast: null, wrongs: 1, wrong: { about: "How many?", said: "One" } };
  const plays = async (heardBefore: string[]) => {
    const [heard, happened] = [new Set(heardBefore), [] as string[]];
    /** Takes any call and does nothing, however deep. */
    const idle = (own: object): never => new Proxy(own, { get: (target, name) => (name in target ? target[name as never] : () => {}), set: () => true }) as never;
    const cabin = { torchHeld: true, console: idle({}) };
    const told = darkStory({
      services: { talk: { busy: false, hush: () => {}, say: async (lines: Line[]) => void happened.push(...lines.map(([, text]) => text)) }, audio: idle({}), gfx: {}, save: { data: { noticed, read: 3, completed: RIDDEN, answered: ["dao"] } } } as never,
      cabin: idle(cabin), room: idle({ list: idle({}) }), words: ["never"], isAtTheWall: false,
      act: async (id) => void happened.push(`(${id})`), onTyped: () => {}, heard: (scene) => heard.has(scene), remember: (scene) => heard.add(scene),
    });
    await vi.runAllTimersAsync();
    await told;
    const runs = happened.join("\n").split(/^\(.*\)$/m).map((run) => run.trim().split("\n").filter(Boolean).length);
    return { did: happened.filter((one) => one.startsWith("(")).join(" "), longest: Math.max(...runs), saidOnlyCopy: happened.includes("That was my only copy.") };
  };
  const both = { first: await plays([]), tornAlready: await plays(["paper-torn"]) };
  vi.unstubAllGlobals();
  vi.useRealTimers();
  expect(both).toEqual({
    first: { did: "(lamp) (wire) (phone) (phone) (mitten) (paper) (next) (next) (next) (next) (tear) (stove) (peg) (plates) (blanket) (phone)", longest: 3, saidOnlyCopy: true },
    tornAlready: { did: "(lamp) (wire) (phone) (phone) (mitten) (peg) (plates) (blanket) (phone)", longest: 3, saidOnlyCopy: false },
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
