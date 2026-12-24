// What the wooden indexer on the desk says and shows. The questions themselves are in chapters.ts: this is the
// same choices, in the order they have there, for somebody who is five.
import type { ChapterId } from "./chapters.ts";
import type { Measure } from "./types.ts";

export const TOY_PICTURES = [
  "club", "fork", "market", "cats", "yam", "sushi", "ape", "land", "cracked-coin", "swap-shop", "rocket", "deposit-box", "sweet", "home-made-coin", "swap-machine",
  "letterbox", "post-office", "dollar", "front-door", "vote", "join", "allow", "price-tag", "sold", "going-home", "born", "expecting", "pass-on", "resize", "brand-new", "deed",
  "all-the-keys", "swap", "lock-up", "unwrap", "take-out", "put-in", "new-lock", "posted", "collected", "wrap", "robot", "new-robot",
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
}
export interface ToyQuestion {
  ask: string;
  blocks: ToyBlock[];
}

const block = (picture: ToyPicture, word: string, ...sieves: [ToyPicture, string, number][]): ToyBlock => ({
  picture, word, sieves: sieves.map(([picture, word]) => ({ picture, word })), found: sieves.map(([, , found]) => found),
});

export const TOY_QUESTIONS: Partial<Record<ChapterId, ToyQuestion>> = {
  dao: {
    ask: "How many votes did the club get?",
    blocks: [block("club", "the club", ["vote", "a vote", 5550], ["join", "joining", 58713], ["allow", "allowed", 16725]), block("fork", "mix-up tool", ["pass-on", "sent", 0])],
  },
  kitties: {
    ask: "How many kittens were born?",
    blocks: [
      block("market", "cat market", ["price-tag", "for sale", 334989], ["sold", "sold", 195895]),
      block("cats", "the cats", ["going-home", "new home", 1120586], ["born", "born", 370788], ["expecting", "expecting", 368224]),
    ],
  },
  defi: {
    ask: "How often did the coin change its size?",
    blocks: [block("yam", "yam coin", ["pass-on", "passed on", 134022], ["resize", "new size", 16], ["brand-new", "brand new", 5]), block("sushi", "sushi coin", ["pass-on", "passed on", 0])],
  },
  jpegs: {
    ask: "How many people were given land?",
    blocks: [block("ape", "the apes", ["pass-on", "new owner", 756], ["allow", "allowed", 763]), block("land", "the land", ["deed", "new owner", 85980], ["all-the-keys", "all the keys", 6684])],
  },
  peg: {
    ask: "How often was the swap shop used?",
    blocks: [block("cracked-coin", "the coin", ["pass-on", "sent", 97974], ["allow", "allowed", 44732]), block("swap-shop", "swap shop", ["swap", "a swap", 18574])],
  },
  merge: {
    ask: "How often did people lock ether up?",
    blocks: [block("rocket", "go-between", ["pass-on", "passed on", 35871]), block("deposit-box", "deposit box", ["lock-up", "locked up", 435746])],
  },
  halt: {
    ask: "How many people sent the shop's coin?",
    blocks: [block("sweet", "wrapped ether", ["unwrap", "unwrapped", 292026]), block("home-made-coin", "shop's coin", ["pass-on", "sent", 48415], ["allow", "allowed", 11621])],
  },
  weekend: {
    ask: "How many dollars went in?",
    blocks: [block("swap-machine", "swap machine", ["take-out", "took out", 48], ["put-in", "put in", 619])],
  },
  letters: {
    ask: "How many secret letters were posted?",
    blocks: [block("letterbox", "letterboxes", ["new-lock", "a new lock", 12197]), block("post-office", "post office", ["posted", "posted", 25771], ["collected", "collected", 1864])],
  },
  head: {
    ask: "How many dollars are moving, right now?",
    blocks: [block("dollar", "digital dollar", ["pass-on", "sent", 371444], ["allow", "allowed", 32517])],
  },
  locks: {
    ask: "How many robot accounts did something?",
    blocks: [block("sweet", "wrapped ether", ["wrap", "wrapped", 34796]), block("front-door", "front door", ["robot", "did something", 26147], ["new-robot", "brand new", 1172])],
  },
};

export const JAR_WORDS = { count: "every one", unique: "each one once", sum: "add them up" } satisfies Record<Measure["kind"], string>;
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
