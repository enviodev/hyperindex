import type { ChapterId } from "../../shared/chapters.ts";
import type { Line } from "./script.ts";

/** `morning` is a ride without a chapter of its own. */
export type PageId = ChapterId | "morning";

export interface Page {
  title: string;
  /** What GM-9 says at the job, word for word: at most 16 words, beginning with "So". */
  so: string;
  /** The grown-up word. */
  word: string;
  wordMeans: string;
  /** One true thing, with its number and its date. */
  fact: string;
  /** The box to look in, on Ethereum: "box 46,147. You can check." */
  box: number;
}

/**
 * One page for each ride, in crayon, for the exercise book on the desk.
 * Every number is in `public/data`: the comment over a page says where. Change a recording, and its page changes too.
 */
export const PAGES: Partial<Record<PageId, Page>> = {
  // level-genesis.json: the first block with a transaction in it.
  genesis: {
    title: "The boxes that remember",
    so: "So nobody can change an old one. All the ones after it would notice.",
    word: "blockchain",
    wordMeans: "Lots of boxes in a row, where each one points at the one before.",
    fact: "The first payment anybody made here is in box 46,147. That was on 7 August 2015, and it's still there.",
    box: 46_147,
  },
  // dao-dolls.json: nine payouts of 258.06 in one transaction.
  dao: {
    title: "The very obedient machine",
    so: "So the machine wasn't broken. It followed its rules, and the rules were wrong.",
    word: "smart contract",
    wordMeans: "A machine that does what its rules say, like a vending machine. It isn't actually smart.",
    fact: "In June 2016 one payment went out nine times, 258 ether each time, before the machine wrote it down.",
    box: 1_718_497,
  },
  // level-kitties.json: `fullness` of 0.95 or more. The box is the first of them.
  kitties: {
    title: "Six places, too many cats",
    so: "So when there isn't room for everybody, whoever pays most goes first.",
    word: "gas",
    wordMeans: "What you pay to have something done here. When lots of people want to, it costs more.",
    fact: "Of the 44 boxes you rode through, 40 were at least 95% full. That was 5 December 2017.",
    box: 4_680_000,
  },
  // level-defi.json: 75 different transactions with a swap in them, in 538 seconds. The box is the first of them.
  defi: {
    title: "The shop with nobody in it",
    so: "So no shopkeeper sets the price. The fewer lemons left, the more each costs.",
    word: "liquidity pool",
    wordMeans: "Two big piles that anybody can swap with. What's left in the piles makes the price.",
    fact: "On 11 August 2020 people swapped coins in machines like this at least 75 times in nine minutes.",
    box: 10_636_540,
  },
  // indexers.json, jpegs-101: up to this box.
  jpegs: {
    title: "Four the same",
    so: "So anybody can have the picture. Only the gold label is yours.",
    word: "NFT",
    wordMeans: "A label there's only one of. It says whose this one is.",
    fact: "By the morning of 1 May 2022, 32,477 wallets had been handed a label for land in a game that wasn't finished.",
    box: 14_690_000,
  },
  // level-peg.json: `price` of blocks 14,745,351 and 14,745,393.
  peg: {
    title: "The dollar that wasn't",
    so: "So a coin that promises a dollar needs something real behind it.",
    word: "stablecoin",
    wordMeans: "A coin that's meant to be worth the same every day. Meant to be.",
    fact: "On 10 May 2022 this one went from 77.5 cents to 70.6 cents in under eleven minutes.",
    box: 14_745_351,
  },
  // indexers.json, merge-100: up to the last block before the Merge. The box is the first one after it.
  merge: {
    title: "The day the hamsters lay down",
    so: "So this railway stopped burning power. Now people leave a deposit to keep it honest.",
    word: "proof of stake",
    wordMeans: "You leave some coins as a promise to be good. If you cheat, you lose some.",
    fact: "By the day the engine changed, 15 September 2022, people had left 435,746 deposits.",
    box: 15_537_394,
  },
  // level-halt.json: `paidOut`, 148 in the first 25 blocks and none in the 19 after. Only these minutes: some were paid later on.
  halt: {
    title: "The duck and the ticket",
    so: "So he gave the shop his duck. All he had left was a promise.",
    word: "custody",
    wordMeans: "When somebody else minds your things for you, and you have to ask to get them back.",
    fact: "On 8 November 2022 the shop paid people back 148 times in five minutes. Then not once in the next three.",
    box: 15_924_846,
  },
  // level-weekend.json: `price` of this block. The promise: US Treasury, Federal Reserve and FDIC, 12 March 2023.
  weekend: {
    title: "Back on Monday",
    so: "So people sold for less, because nobody knew if the bank would give the dollars back.",
    word: "reserves",
    wordMeans: "The real dollars that are kept behind a digital one, so that you can swap it back.",
    fact: "At 06:43 on Saturday 11 March 2023 somebody sold digital dollars for 83.6 cents each. On the Sunday the government said everybody with money in that bank would get it back.",
    box: 16_803_137,
  },
  // indexers.json, letters-101: up to this box.
  letters: {
    title: "The door that knew",
    so: "So everybody sees the letter go past. Only the right door knows whose it is.",
    word: "stealth address",
    wordMeans: "An address made for just one letter, so the envelope doesn't say who really gets it.",
    fact: "One post office for these had sent 25,771 letters by 23 December 2026. Anybody can count them. None of them says who it's for.",
    box: 26_690_000,
  },
  // indexers.json, letters-101: 14.2 million blocks in 29.4 seconds, up to this box.
  head: {
    title: "One very long question",
    so: "So an indexer reads the notebook once and keeps the answer. Nobody has to ask again.",
    word: "indexer",
    wordMeans: "A patient friend who reads the whole notebook once, keeps up with the new pages, and remembers the answers.",
    fact: "On 24 December 2026 one searched 14 million boxes in 29 seconds, to count the sealed letters.",
    box: 26_690_000,
  },
  // pieces.json, merge-100-lamps: 50 rows, and their `blocks` add up to 6,501. The ride itself is on a railway that one company runs, so it's no example.
  locks: {
    title: "Toot",
    so: "So with nobody in charge, you have to ask everybody. And look. They came.",
    word: "decentralised",
    wordMeans: "Nobody's in charge, so everybody has to be, a bit. It's a long word for sharing.",
    fact: "In September 2022, the last 6,501 boxes of the old engine were made at 50 different addresses. None of them was in charge.",
    box: 15_537_393,
  },
  // level-head.json: boxes are counted from zero, and this is the last one on the ride, at 12:15:35 UTC.
  morning: {
    title: "The empty box",
    so: "So the next box is empty until somebody does something. Anybody can.",
    word: "permissionless",
    wordMeans: "You don't have to ask anybody first. You can just join in.",
    fact: "At a quarter past twelve on 24 December 2026, this railway had 26,700,173 boxes. Then somebody made another one.",
    box: 26_700_172,
  },
};

/** Said as the page goes into the book. */
export const grownUpWord = (id: PageId): Line => ["gm9", `The grown-up word for that is ${PAGES[id]!.word}.`];
