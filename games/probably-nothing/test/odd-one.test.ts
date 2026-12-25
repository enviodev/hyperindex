import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { OddOne, ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import type { Voices } from "../src/engine/voices.ts";
import { ODD_LINES } from "../src/story/odd-lines.ts";
import type { Line } from "../src/story/script.ts";
import type { Tunnel } from "../src/world/tunnel.ts";
import type { Wagon } from "../src/world/wagon.ts";
import { Talk } from "../src/story/talk.ts";
import { drawOtherDays } from "../src/ride/when.ts";
import { type RideId, RIDES } from "../src/together/lamp-list.ts";

/** As many of a hall's tags as are on show wherever there is the least room for them. */
const ALWAYS_SHOWN = 3;
function levelOf(ride: RideId): LevelData {
  const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  if (ride === "morning") level.blocks = level.blocks.slice(-20);
  drawOtherDays(level, ride);
  return level;
}

test("every ride has one thing that doesn't match the rest, it is in what was recorded, on show, and never by the first arch, which is passed before anybody has read the riddle", () => {
  const found = RIDES.map((ride) => {
    const level = levelOf(ride);
    const oddTags = showTheOddOne(level, ride);
    const where = ODD_ONES[ride];
    if ("signed" in where) return [ride, level.blocks.flatMap(({ graffiti }, hall) => (graffiti === where.signed ? [hall] : []))];
    return [ride, level.blocks.flatMap(({ targets }, hall) => targets.slice(0, ALWAYS_SHOWN).filter((target) => oddTags.has(target)).map(({ label }) => `${hall}: ${label}`))];
  });
  const wei = "Sent 0.000000000000000001 ETH";
  expect(Object.fromEntries(found)).toEqual({
    genesis: [15],
    dao: [12, 19, 20],
    kitties: ["21: Birth of Kitty #88,688"],
    defi: [2, 5],
    jpegs: ["12: Sent 0.10 ETH to themselves", "14: Sent 0.0008 ETH to themselves"],
    peg: [25],
    merge: ["35: Bought the name \"wesurvivedthemerge\""],
    halt: [2, 6, 8, 11, 15, 17, 21, 23, 24, 25, 27, 31, 36],
    weekend: [25],
    letters: ["27: Sealed. 37101010…"],
    head: ["19: Sent 0.00000000000000016 ETH", "21: Sent 0.00027 dollars (USDC)", "23: Sent 0.000066 dollars (USDC)", "30: Sent 0.00024 dollars (USDC)", "32: Sent 0.00060 dollars (USDC)", "37: Sent 0.0000000068 ETH"],
    locks: [1, 2, 4, 4, 7, 7, 8, 19, 26, 26, 29].map((hall) => `${hall}: ${wei}`),
    morning: [16],
  });
});

test("the odd tag can't be lit from further away than it can be found, until it has been", async () => {
  const makeCanvas = () => {
    const canvas = { getContext: () => context };
    const context: unknown = new Proxy({}, { get: (_, key) => (key === "canvas" ? canvas : key === "getImageData" ? () => ({ data: [] }) : key === "measureText" ? () => ({ width: 1 }) : () => {}), set: () => true });
    return canvas;
  };
  vi.stubGlobal("document", { createElement: makeCanvas });
  const level = levelOf("merge");
  const oddTags = showTheOddOne(level, "merge");
  const [odd] = oddTags;
  const ordinary = level.blocks[0]!.targets[0]!;
  const tunnel = { halls: [{ index: 0, data: level.blocks[35], records: [{ data: odd, position: new THREE.Vector3() }] }] } as unknown as Tunnel;
  const oddOne = OddOne.make({ ride: "merge", oddTags, tunnel, wagon: { body: new THREE.Group() } as unknown as Wagon, sounds: { bell: () => {}, plate: () => {}, pop: () => {} }, isFound: false, isStill: false, saying: () => null, onFound: () => {} })!;
  const before = [oddOne.reachOf(odd!), oddOne.reachOf(ordinary)];
  oddOne.spots[0]!.light();
  await Promise.resolve();
  vi.unstubAllGlobals();
  expect([before, oddOne.reachOf(odd!)]).toEqual([[10, undefined], undefined]);
});

test("a riddle is short", () => {
  expect(RIDES.filter((ride) => ODD_LINES[ride].riddle.split(" ").length > 12)).toEqual([]);
});

test("what is said about it comes before anything else that is waiting, but not in the middle of a conversation", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ append: () => {}, childElementCount: 0 }), createElement: () => ({}) });
  const talk = new Talk({ say: async () => ({ seconds: 1, stop: () => {} }) } as unknown as Voices);
  const [asks, answers, later]: Line[] = [["gm9", "Is it far?"], ["quorum", "No."], ["gm9", "Mind the step."]];
  void talk.say([asks!, answers!]);
  void talk.say([later!]);
  const heard: string[] = [];
  for (let i = 0; i < 60; i++) {
    talk.update(0.1);
    await Promise.resolve();
    await Promise.resolve();
    if (talk.line && talk.line[1] !== heard.at(-1)) heard.push(talk.line[1]);
    if (i === 3) talk.interject(ODD_LINES.defi.said);
  }
  vi.unstubAllGlobals();
  expect(heard).toEqual(["Is it far?", "No.", ODD_LINES.defi.said[1], "Mind the step."]);
});
