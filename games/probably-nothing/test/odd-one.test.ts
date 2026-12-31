import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, test, vi } from "vitest";
import { MORNING_HALLS } from "../shared/chapters.ts";
import type { LevelBlock, LevelData, Target } from "../shared/types.ts";
import { COVERED, hideGems } from "../src/ride/gems.ts";
import { OddOne } from "../src/ride/odd-one.ts";
import { drawOtherDays, OTHER_DAYS } from "../src/ride/when.ts";
import { type Gem, HIDDEN_GEMS, ODD_TAGS } from "../src/story/hidden-gems.ts";
import { OWN_KIND, SHELF_STOCK } from "../src/story/shelf-stock.ts";
import { ODD_LINES } from "../src/story/odd-lines.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
import type { Tunnel } from "../src/world/tunnel.ts";
import type { Wagon } from "../src/world/wagon.ts";

/** Pictures hang on the wall. */
const isPicture = (kind: string) => kind === "nft" || kind === "mint";
/** As many of a hall's things as stand on its shelves wherever there is the least room for them. */
const ALWAYS_SHOWN = 3;
function levelOf(ride: RideId): LevelData {
  const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
  if (ride === "morning") level.blocks = level.blocks.slice(-MORNING_HALLS);
  return level;
}

/** Every written tag of a ride, the riddle's too, and the hall in which it really hangs. */
function hung(ride: RideId): { gem: Gem; hall: number; isShown: boolean; block: LevelBlock }[] {
  const { blocks } = hangTags(ride).level;
  return [...HIDDEN_GEMS[ride], ODD_TAGS[ride]].flatMap((gem) => blocks.flatMap((block, hall) => {
    const place = block.targets.findIndex(({ tag }) => tag?.title === gem.title);
    return place < 0 ? [] : [{ gem, hall, isShown: place < ALWAYS_SHOWN, block }];
  }));
}
function hangTags(ride: RideId): { level: LevelData; odd: Target } {
  const level = levelOf(ride);
  drawOtherDays(level, ride);
  return { level, odd: hideGems(level, ride) };
}

test("every written tag of a ride is on show once, in the hall that it names, and nothing else has one", () => {
  const wrong = RIDES.flatMap((ride) => {
    const { level, odd } = hangTags(ride);
    const written = [...HIDDEN_GEMS[ride], ODD_TAGS[ride]];
    const places = hung(ride);
    const last = level.blocks.length - 1;
    const faults = {
      "isn't where it says": places.filter(({ gem, hall }) => hall !== gem.hall).map(({ gem }) => gem.title),
      "stands behind something, or where the wagon stops before it": places.filter(({ hall }) => hall >= last || COVERED[ride]?.includes(hall)).map(({ gem }) => gem.title),
      "may be left out": places.filter(({ isShown }) => !isShown).map(({ gem }) => gem.title),
      "is not there once": places.length === written.length ? [] : ["one of them"],
      "has a tag and isn't written": level.blocks.flatMap(({ targets }) => targets.flatMap(({ tag }) => (tag && !written.some(({ title }) => title === tag.title) ? [tag.title] : []))),
      "has a riddle, and is before the first two arches or not the one that is found": ODD_TAGS[ride].hall < 2 || !level.blocks[ODD_TAGS[ride].hall]!.targets.includes(odd) ? [ODD_TAGS[ride].title] : [],
    };
    return Object.entries(faults).flatMap(([fault, titles]) => titles.map((title) => `${ride}: ${title} ${fault}`));
  });
  expect(wrong).toEqual([]);
});

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The last month of each that is still in it. */
const SEASONS: Record<string, number> = { Spring: 5, Summer: 8, Autumn: 11, Winter: 12 };
/** The month that somebody sees when they are in a hall, as 2016-06. Where a card says none, it is the one of the box, if that is of the same year. */
function monthOf({ drawn, time }: LevelBlock, card: string | null): string {
  const box = new Date(time * 1000).toISOString().slice(0, 7);
  if (!drawn) return box;
  const named = MONTHS.findIndex((month) => card?.includes(month)) + 1 || SEASONS[card?.split(" ")[0] ?? ""];
  return named ? `${drawn.year}-${String(named).padStart(2, "0")}` : box.startsWith(String(drawn.year)) ? box : `${drawn.year}-01`;
}

test("no tag tells what hasn't happened yet, on the day of its hall or in the story", () => {
  const early = RIDES.flatMap((ride) => hung(ride).flatMap(({ gem: { title, since, after }, hall, block }) => {
    const card = OTHER_DAYS[ride]?.find(({ halls: [from, to] }) => hall >= from && hall <= to)?.card ?? null;
    const shown = monthOf(block, card);
    return [...(since && since > shown ? [`${ride}: ${title} is of ${since}, and hangs in ${shown}`] : []), ...(after !== undefined && hall <= after ? [`${ride}: ${title} hangs in hall ${hall} and gives away hall ${after}`] : [])];
  }));
  expect(early).toEqual([]);
});

const EVERY_TAG = RIDES.flatMap((ride) => [...HIDDEN_GEMS[ride], ODD_TAGS[ride]]);
/** What counts or measures without a digit. */
const IN_WORDS = /\b(hundred|thousand|million|billion|half|third|doubled|tripled|(two|three|four|five|six|seven|eight|nine|ten|twenty) years)\b/i;
/** Numbers and years in what is plainly silly, or only counts. */
const PLAINLY_SILLY = ["Only for nerds", "A vote about voting", "Member number 12", "Lemonade", "One of a kind", "Please hold the line", "The small print", "Password1", "123456", "Your call is important"];

test("whatever really happened has a source over it, with an address, and nothing is excused that needn't be", () => {
  const lines = readFileSync(new URL("../src/story/hidden-gems.ts", import.meta.url), "utf8").split("\n");
  const tellsOfTheWorld = ({ title, under, since }: Gem) => since !== undefined || /\d/.test(title + under) || IN_WORDS.test(`${title} ${under}`) || MONTHS.some((month) => month !== "May" && `${title} ${under}`.split(/\W/).includes(month));
  const commentOver = (title: string) => {
    const at = lines.findIndex((line) => line.includes(`gem(`) && line.includes(`${JSON.stringify(title)}, `));
    let from = at;
    while (lines[from - 1]!.trim().startsWith("//")) from--;
    return lines.slice(from, at).join(" ");
  };
  const needy = EVERY_TAG.filter(tellsOfTheWorld);
  expect({
    withoutSource: needy.filter(({ title }) => !PLAINLY_SILLY.includes(title) && !commentOver(title).includes("https://")).map(({ title }) => title),
    needlesslyExcused: PLAINLY_SILLY.filter((title) => !needy.some((tag) => tag.title === title)),
  }).toEqual({ withoutSource: [], needlesslyExcused: [] });
});

/** What nobody knows who hasn't been there. HODL is on a tag of its own, which explains it. */
const TRADE = ["lambo", "floor price", "wei", "gwei", "hash", "nodes?", "miners?", "staking", "airdrop", "rug", "ape in", "degen", "whitepaper", "mainnet", "dao", "nfts?", "defi", "gas", "blobs?", "tvl"];

test("whoever knows nothing about any of it can read every tag and every riddle", () => {
  const texts = [...EVERY_TAG.flatMap(({ title, under }) => [title, under]), ...RIDES.flatMap((ride) => [ODD_LINES[ride].riddle, ODD_LINES[ride].said[1]])];
  const strange = texts.filter((text) => /[^\x20-\x7e]/.test(text) || /[a-z]\d[a-z]/i.test(text) || new RegExp(`\\b(${TRADE.join("|")})\\b`, "i").test(text));
  expect(strange).toEqual([]);
});

/** Odd by its words and not by what it is: a letter among letters, and the coins, cats and suitcases that some rides are full of. */
const ODD_BY_ITS_WORDS: readonly RideId[] = ["genesis", "kitties", "jpegs", "letters", "head", "locks"];

test("what a riddle asks for is there once on its ride: whoever sees one has found it", () => {
  const wrong = RIDES.filter((ride) => !ODD_BY_ITS_WORDS.includes(ride)).flatMap((ride) => {
    const { on } = ODD_TAGS[ride];
    const others = hangTags(ride).level.blocks.flatMap(({ targets }) => targets.filter(({ kind, thing }) => (thing ?? kind) === on)).length;
    return others === 1 ? [] : [`${ride}: ${others} of ${on}`];
  });
  expect(wrong).toEqual([]);
});

const MOST_ON_ONE_THING = 9;

test("no thing has a joke on it more than nine times in the whole game", () => {
  const count = new Map<string, number>();
  for (const { on } of EVERY_TAG) count.set(on, (count.get(on) ?? 0) + 1);
  expect([...count].filter(([, tags]) => tags > MOST_ON_ONE_THING)).toEqual([]);
});

test("what has no tag belongs to the ride: hardly any two rides share a shelf, nothing stands in a hall twice, and nobody mistakes it for a thing with a joke on it", () => {
  const wrong = RIDES.flatMap((ride) => {
    const level = levelOf(ride);
    const gems = new Set<string>([...HIDDEN_GEMS[ride], ODD_TAGS[ride]].map(({ on }) => on));
    hideGems(level, ride);
    const plain = level.blocks.map(({ targets }) => targets.filter(({ tag, kind }) => tag === null && !isPicture(kind) && kind !== OWN_KIND[ride]).map(({ thing }) => thing ?? "nothing of this ride"));
    const twice = plain.flatMap((things) => things.filter((thing, i) => things.indexOf(thing) !== i));
    const sharedWith = RIDES.filter((other) => other !== ride && SHELF_STOCK[other].filter((thing) => SHELF_STOCK[ride].includes(thing)).length > 3);
    const faults = { twice: [...new Set(twice)], alsoJokes: SHELF_STOCK[ride].filter((thing) => gems.has(thing)), sharedWith };
    return Object.values(faults).some((fault) => fault.length > 0) ? [{ ride, ...faults }] : [];
  });
  expect(wrong).toEqual([]);
});

test("a tag can be read at a glance", () => {
  const long = EVERY_TAG.filter(({ title, under }) => title.length > 26 || under.length > 46);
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
  const oddOne = OddOne.make({ ride: "merge", oddTag, tunnel, wagon: { body: new THREE.Group() } as unknown as Wagon, sounds: { bell: () => {}, plate: () => {}, pop: () => {} }, isFound: false, isStill: () => false, saying: () => null, onFound: () => {} })!;
  const before = [oddOne.reachOf(oddTag), oddOne.reachOf(ordinary)];
  oddOne.spots[0]!.light();
  await Promise.resolve();
  vi.unstubAllGlobals();
  expect([before, oddOne.reachOf(oddTag)]).toEqual([[10, undefined], undefined]);
});

test("a riddle has at most 12 words, and so has every sentence of the two that are said of it", () => {
  const isShort = (text: string) => text.split(" ").length <= 12;
  const long = RIDES.filter((ride) => {
    const sentences = ODD_LINES[ride].said[1].split(/(?<=[.!?]) /);
    return !isShort(ODD_LINES[ride].riddle) || sentences.length > 2 || !sentences.every(isShort);
  });
  expect(long).toEqual([]);
});

test("no joke is told twice", () => {
  const titles = [...EVERY_TAG.flatMap(({ title, under }) => [title, under]), ...RIDES.flatMap((ride) => [ODD_LINES[ride].riddle, ODD_LINES[ride].said[1]])];
  expect(titles.filter((words, i) => titles.indexOf(words) !== i)).toEqual([]);
});
