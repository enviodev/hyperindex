import type { Target } from "../../shared/types.ts";
import { clamp } from "../engine/math.ts";
import { fittedLines } from "../engine/line-breaks.ts";
import { TAG_WORDS } from "../story/notes.ts";

const HEX = /0x[0-9a-f]{4}…[0-9a-f]{4}/;
const coins = (name: string): string => (HEX.test(name) ? "coins" : name);
const ONE_OF_A_KIND = /^NFT 0x\S+ /;

/** What is written on a tag, for what is in the recording: that is kept as it was recorded, since the days are packed by its words. */
const WORDS: readonly (readonly [recorded: RegExp, label: (...found: string[]) => string])[] = [
  [/^Block reward\. Miner says ".*"$/s, () => "Chocolate money"],
  [/^Wages, (.*) ETH\. Signed ".*"$/s, (paid) => `${paid} ETH`],
  [/^(?:Block reward|Wages for a box): (.*)$/, (paid) => paid!],
  [/^Transfer of .*$/, () => "Sent some coins"],
  [/^Transfer (.*)$/, (what) => `Sent ${what}`],
  [/^Minted (.*)$/, (which) => `New: ${which!.replace(ONE_OF_A_KIND, "a picture, ")}`],
  [/^(?:Sold|Passed) on (.*)$/, (which) => `Passed on: ${which!.replace(ONE_OF_A_KIND, "a picture, ")}`],
  [/^Approved unlimited (.*)\. To a stranger\.$/, (name) => `May take ALL your ${coins(name!)}`],
  [/^Approved ALL of (.*)$/, (name) => `May take ALL your ${HEX.test(name!) ? "pictures" : name}`],
  [/^Approval on (.*)$/, (name) => `May take some ${coins(name!)}`],
  [/^Swap on .*$/, () => "Swapped coins"],
  [/^Birth of Kitty (.*)$/, (which) => `Kitten ${which}`],
  [/^Deposit 32 ETH, no refunds$/, () => "32 ETH"],
  [/^A vote! In a DAO!$/, () => "A vote"],
  [/^Blob\. Expires in 18 days$/, () => "Gone in 18 days"],
  [/^Deployed .*$/, () => "Nobody has checked it"],
  [/^Reverted\. Gas paid in full$/, () => "It didn't work"],
];

/** Nobody can see how much "1.7e-11" is, or picture the other end of it. */
const inWords = (label: string): string => label.replace("a ridiculous number of", "far too many").replace(/\d\.\de-\d+/, "next to no");

/** In everyday words. What it doesn't know is left as it is. */
export function tagLabel(recorded: string): string {
  for (const [words, label] of WORDS) {
    const found = words.exec(recorded);
    if (found) return inWords(label(...found.slice(1)));
  }
  return inWords(recorded);
}
/** What stands on the tag of a thing, or null if it has none. */
export const tagOf = ({ tag, kind, label }: Pick<Target, "tag" | "kind" | "label">): { title: string; under: string } | null => (tag === undefined ? { title: tagLabel(label), under: TAG_WORDS[kind] } : tag);
/** Whether its tag says that a machine may take as much as it likes. */
export const mayTakeAll = (thing: Pick<Target, "tag" | "kind" | "label">): boolean => tagOf(thing)?.title.startsWith("May take ALL") ?? false;
/** Written by hand, and so it has a title before and a punchline behind. What is in the recording has all of it on one side. */
export const hasTwoFaces = ({ tag, kind }: Pick<Target, "tag" | "kind">): boolean => (tag === undefined ? kind === "envelope" : tag !== null);

/** Of the picture of a tag, in pixels: its size, its red edge, and how large the writing on one of its two faces can be. */
export const TAG_PICTURE = { width: 340, height: 112, edge: 9, letters: { largest: 60, least: 34.5, most: 324, high: 95 } } as const;
/** One face of a tag, in one line or two, as large as it can be read from furthest away. */
export function faceLines(text: string, widthOf: (text: string, size: number) => number): { lines: string[]; size: number } {
  const { largest, least, most, high } = TAG_PICTURE.letters;
  const within = (shrinksTo: number) => fittedLines(text, widthOf, { largest, least, most, linesAt: (size) => Math.floor(high / size), shrinksTo });
  // A better break is worth smaller letters, but none that are too small.
  return within(clamp(least / within(1).size, 0.82, 1));
}
