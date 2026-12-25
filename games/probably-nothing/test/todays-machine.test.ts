import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TodaysMachine } from "../src/cabin/todays-machine.ts";
import { TODAY } from "../src/story/today-lines.ts";
import type { TodaysQuestion } from "../src/together/todays-question.ts";
import { paperOnly } from "./paper-only.ts";

// Nobody looks at the drawings here, and each takes a while.
vi.mock("../src/cabin/indexer-toy-pictures.ts", async (original) => ({ ...(await original<object>()), drawChoice: () => document.createElement("canvas"), drawWords: () => document.createElement("canvas"), drawJar: () => document.createElement("canvas") }));

const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const QUESTION: TodaysQuestion = {
  today: "2026-12-25", shape: "boxesInADay", about: "25 December 2016", ask: "How many boxes set off in one whole day?",
  choices: ["610", "6,100", "61,000", "610,000"].map((word, i) => ({ word, hint: i < 1 ? "More than that." : "Not that many." })),
  right: 1, number: 6081, things: 29, truth: "6,081 in a day.",
};
async function held(tries: number[] = [], count = 3) {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof TodaysMachine.load>[0];
  const kept: number[][] = [];
  const machine = await TodaysMachine.load(sounds, QUESTION, { tries, count }, { tried: (so) => kept.push([...so]), show: async () => TODAY.copied, keep: async () => TODAY.saved });
  machine.isHeld = true;
  const camera = new THREE.PerspectiveCamera(62, 1.5);
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) {
      machine.hold(camera, DT);
      machine.update(DT);
      await Promise.resolve();
    }
  };
  await wait(1.5);
  const canPress = () => machine.grips.filter(({ enabled }) => enabled !== false).map(({ id }) => id);
  return { machine, kept, wait, canPress };
}

test("a wrong block is eaten, and the right one ends it before the goes are up", async () => {
  const { machine, kept, wait, canPress } = await held();
  const before = canPress();
  machine.choose(2);
  // Nobody has a second go while it is still looking at the first.
  machine.choose(0);
  await wait(4);
  const after = canPress();
  machine.key({ key: "2" });
  await wait(9);
  machine.choose(3);
  await wait(2);
  expect({ before, after, atTheEnd: canPress(), marks: machine.marks, isAnswered: machine.isAnswered, kept }).toEqual({
    before: ["today-0", "today-1", "today-2", "today-3"], after: ["today-0", "today-1", "today-3"], atTheEnd: ["today-tag-0", "today-tag-1"],
    marks: [false, true], isAnswered: true, kept: [[2], [2, 1]],
  });
});

test("after three wrong ones the right one goes in by itself, and that isn't a go", async () => {
  const { machine, kept, wait } = await held([0]);
  machine.choose(2);
  await wait(4);
  machine.choose(3);
  await wait(10);
  expect([machine.marks, machine.isAnswered, kept]).toEqual([[false, false, false], true, [[0, 2], [0, 2, 3]]]);
});

test("a box that was finished before is as it was left, and asks nothing again", async () => {
  const { machine, kept, canPress } = await held([1], 4);
  expect([machine.marks, machine.isAnswered, canPress(), kept]).toEqual([[true], true, ["today-tag-0", "today-tag-1"], []]);
});
