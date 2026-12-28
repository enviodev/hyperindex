import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { MORNING_HALLS } from "../shared/chapters.ts";
import type { LevelData } from "../shared/types.ts";
import { hideGems } from "../src/ride/gems.ts";
import { OddOne } from "../src/ride/odd-one.ts";
import { HIDDEN_GEMS, ODD_TAGS } from "../src/story/hidden-gems.ts";
import { ODD_LINES } from "../src/story/odd-lines.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import type { Tunnel } from "../src/world/tunnel.ts";
import type { Wagon } from "../src/world/wagon.ts";

/** As many of a hall's things as stand on its shelves wherever there is the least room for them. */
const ALWAYS_SHOWN = 3;
function levelOf(ride: RideId): LevelData {
  const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  if (ride === "morning") level.blocks = level.blocks.slice(-MORNING_HALLS);
  return level;
}

test("every written tag of a ride is on show, the riddle's is past the first two arches, and nothing else has one", () => {
  const wrong = RIDES.filter((ride) => {
    const level = levelOf(ride);
    const odd = hideGems(level, ride);
    const shown = level.blocks.flatMap(({ targets }) => targets.slice(0, ALWAYS_SHOWN).flatMap(({ tag }) => (tag ? [tag.title] : [])));
    const tagged = level.blocks.flatMap(({ targets }) => targets.filter(({ tag }) => tag !== null)).length;
    const written = [...HIDDEN_GEMS[ride], ODD_TAGS[ride]].map(({ title }) => title);
    return shown.toSorted().join() !== written.toSorted().join() || tagged !== written.length || !level.blocks[ODD_TAGS[ride].hall]!.targets.includes(odd) || ODD_TAGS[ride].hall < 2;
  });
  expect(wrong).toEqual([]);
});

test("a tag can be read at a glance", () => {
  const long = Object.values(HIDDEN_GEMS).flat().concat(Object.values(ODD_TAGS)).filter(({ title, under }) => title.length > 26 || under.length > 46);
  expect(long).toEqual([]);
});

test("the odd tag can't be lit from further away than it can be found, until it has been", async () => {
  const makeCanvas = () => {
    const canvas = { getContext: () => context };
    const context: unknown = new Proxy({}, { get: (_, key) => (key === "canvas" ? canvas : key === "getImageData" ? () => ({ data: [] }) : key === "measureText" ? () => ({ width: 1 }) : () => {}), set: () => true });
    return canvas;
  };
  vi.stubGlobal("document", { createElement: makeCanvas });
  const level = levelOf("merge");
  const oddTag = hideGems(level, "merge");
  const ordinary = level.blocks[0]!.targets[0]!;
  const tunnel = { halls: [{ records: [{ data: oddTag, position: new THREE.Vector3() }] }] } as unknown as Tunnel;
  const oddOne = OddOne.make({ ride: "merge", oddTag, tunnel, wagon: { body: new THREE.Group() } as unknown as Wagon, sounds: { bell: () => {}, plate: () => {}, pop: () => {} }, isFound: false, isStill: false, saying: () => null, onFound: () => {} })!;
  const before = [oddOne.reachOf(oddTag), oddOne.reachOf(ordinary)];
  oddOne.spots[0]!.light();
  await Promise.resolve();
  vi.unstubAllGlobals();
  expect([before, oddOne.reachOf(oddTag)]).toEqual([[10, undefined], undefined]);
});

test("a riddle is short", () => {
  expect(RIDES.filter((ride) => ODD_LINES[ride].riddle.split(" ").length > 12)).toEqual([]);
});

test("no joke is told twice", () => {
  const titles = Object.values(HIDDEN_GEMS).flat().concat(Object.values(ODD_TAGS)).flatMap(({ title, under }) => [title, under]);
  expect(titles.filter((words, i) => titles.indexOf(words) !== i)).toEqual([]);
});
