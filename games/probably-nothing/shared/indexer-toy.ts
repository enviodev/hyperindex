// What the wooden indexer on the desk says and shows. The questions themselves are in chapters.ts: this is the
// same choices, in the order they have there, for somebody who is five.
import type { ChapterId } from "./chapters.ts";
import type { Measure } from "./types.ts";

export const TOY_PICTURES = [
  "club", "fork", "market", "cats", "yam", "sushi", "ape", "land", "cracked-coin", "swap-shop", "rocket", "deposit-box", "sweet", "home-made-coin", "swap-machine",
  "letterbox", "post-office", "dollar", "front-door", "vote", "join", "allow", "price-tag", "sold", "going-home", "born", "expecting", "pass-on", "resize", "brand-new", "deed",
  "all-the-keys", "swap", "lock-up", "unwrap", "take-out", "put-in", "new-lock", "posted", "collected", "wrap", "robot", "new-robot", "parcel",
] as const;
export type ToyPicture = (typeof TOY_PICTURES)[number];
export interface ToyWord {
  picture: ToyPicture;
  word: string;
}
/** A block for a contract, with a sieve for each kind of note it writes. */
export interface ToyBlock extends ToyWord {
  sieves: ToyWord[];
  /** How many of each were found between the question's first block and its last, as the recordings have it. */
  found: number[];
  /** And how many different ones those were, where that can be asked. */
  different: number[];
}
export interface ToyQuestion {
  ask: string;
  blocks: ToyBlock[];
}

const block = (picture: ToyPicture, word: string, ...sieves: [ToyPicture, string, found: number, different?: number][]): ToyBlock => ({
  picture, word, sieves: sieves.map(([picture, word]) => ({ picture, word })), found: sieves.map(([, , found]) => found), different: sieves.map(([, , found, different = found]) => different),
});

export const TOY_QUESTIONS: Partial<Record<ChapterId, ToyQuestion>> = {
  dao: {
    ask: "How many votes did the club get?",
    blocks: [block("club", "the club", ["vote", "a vote", 5550, 2057], ["join", "joining", 58713, 26228], ["allow", "permission", 16725, 15938]), block("fork", "mix-up tool", ["pass-on", "sent", 0, 0])],
  },
  kitties: {
    ask: "How many kittens were born?",
    blocks: [
      block("market", "cat market", ["price-tag", "for sale", 334989, 227515], ["sold", "sold", 195895, 47418]),
      block("cats", "the cats", ["going-home", "new home", 1120586, 37322], ["born", "born", 370788, 37441], ["expecting", "expecting", 368224, 37578]),
    ],
  },
  defi: {
    ask: "How often did the coin change its size?",
    blocks: [block("yam", "yam coin", ["pass-on", "passed on", 134022, 12700], ["resize", "new size", 16, 16], ["brand-new", "brand new", 5, 3]), block("sushi", "sushi coin", ["pass-on", "passed on", 0, 0])],
  },
  jpegs: {
    ask: "How many people were given land?",
    blocks: [block("ape", "the apes", ["pass-on", "new owner", 756, 355], ["allow", "permission", 763, 386]), block("land", "the land", ["deed", "new owner", 85980, 32477], ["all-the-keys", "all the keys", 6684, 5574])],
  },
  peg: {
    ask: "How often was the swap shop used?",
    blocks: [block("cracked-coin", "the coin", ["pass-on", "sent", 97974, 5978], ["allow", "permission", 44732, 5655]), block("swap-shop", "swap shop", ["swap", "a swap", 18574, 1018])],
  },
  merge: {
    ask: "How often did people lock coins up?",
    blocks: [block("rocket", "go-between", ["pass-on", "passed on", 35871, 6215]), block("deposit-box", "deposit box", ["lock-up", "locked up", 435746, 428439])],
  },
  halt: {
    ask: "How many people sent the shop's coin?",
    blocks: [block("sweet", "wrapped coins", ["unwrap", "unwrapped", 292026, 26304]), block("home-made-coin", "shop's coin", ["pass-on", "sent", 48415, 9475], ["allow", "permission", 11621, 2854])],
  },
  weekend: {
    ask: "How many dollars went in?",
    blocks: [block("swap-machine", "swap machine", ["take-out", "took out", 48], ["put-in", "put in", 619])],
  },
  letters: {
    ask: "How many secret letters were posted?",
    blocks: [block("letterbox", "letterboxes", ["new-lock", "a new lock", 12197, 12053]), block("post-office", "post office", ["posted", "posted", 25771, 25767], ["collected", "collected", 1864, 1864])],
  },
  head: {
    ask: "How many dollars are moving, right now?",
    blocks: [block("dollar", "digital dollar", ["pass-on", "sent", 371444], ["allow", "permission", 32517])],
  },
  locks: {
    ask: "How many robot accounts did something?",
    blocks: [block("sweet", "wrapped coins", ["wrap", "wrapped", 34796, 301]), block("front-door", "front door", ["robot", "did something", 26147, 9207], ["new-robot", "brand new", 1172, 1172])],
  },
};

export const JAR_WORDS = { count: "every one", unique: "one for each", sum: "add them up" } satisfies Record<Measure["kind"], string>;
export const STEP_WORDS = ["Which machine?", "Which of its notes?", "Count them how?"] as const;

/** Most of these that fit in a jar, and what one of them can stand for. */
const FULL_JAR = 50;
/** One wooden note stands for this many real ones, always a number a child can say. */
export function notesInOne(found: number): number {
  for (let ten = 1; ; ten *= 10) for (const times of [1, 2, 5]) if (found <= times * ten * FULL_JAR) return times * ten;
}

/** To two figures, so it can be said out loud. */
export function sayable(value: number): string {
  if (value < 1) return "less than one";
  const ten = 10 ** Math.max(0, Math.floor(Math.log10(value)) - 1);
  return (Math.round(value / ten) * ten).toLocaleString("en-US");
}
