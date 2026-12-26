import type { ChapterId } from "../../shared/chapters.ts";

/** `morning` is a ride without a chapter of its own. */
export type PageId = ChapterId | "morning";

export interface Page {
  title: string;
  /** What GM-9 says once the job is done, word for word: what came of it, and what really happened. At most 18 words. */
  so: string;
  /** The same as evidence, under its piece on the shelf: at most 6 words. Nothing of the last morning goes home. */
  found?: string;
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
    so: "Now it stays in there. The first payment, from 2015, is still in its box, too.",
    found: "What's in the box stays.",
    word: "blockchain",
    wordMeans: "A long row of boxes. Each one is tied to the one before.",
    fact: "The first payment anybody made here is in box 46,147. That was on 7 August 2015, and it's still there.",
    box: 46_147,
  },
  // dao-dolls.json: nine payouts of 258.06 in one transaction.
  dao: {
    title: "The very obedient machine",
    so: "One ball, and it paid three times. That's how somebody took almost a third of the club's money.",
    found: "It paid three times for one.",
    word: "smart contract",
    wordMeans: "A machine that does just what its rules say, like a sweet machine.",
    fact: "In June 2016 one machine paid the same 258 ether nine times before it wrote it down.",
    box: 1_718_497,
  },
  // level-kitties.json: `fullness` of 0.95 or more. The box is the first of them.
  kitties: {
    title: "Six places, too many cats",
    so: "You paid more than the cat, so the envelope got in. That week, everybody had to.",
    found: "Whoever pays most goes first.",
    word: "gas",
    wordMeans: "What you pay to get into a box. When it's busy, it costs more.",
    fact: "You rode through 44 boxes on 5 December 2017. 40 of them were nearly full.",
    box: 4_680_000,
  },
  // level-defi.json: 75 different transactions with a swap in them, in 538 seconds. The box is the first of them.
  defi: {
    title: "The shop with nobody in it",
    so: "You took lemons, so the rest cost more. No shopkeeper, and it never shuts.",
    found: "A shop with nobody in it.",
    word: "liquidity pool",
    wordMeans: "Two big piles. You put one thing in, and take the other out.",
    fact: "On 11 August 2020, people used machines like this at least 75 times in nine minutes.",
    box: 10_636_540,
  },
  // indexers.json, jpegs-101: up to this box.
  jpegs: {
    title: "Four of the same",
    so: "Anybody can have the picture. Only one gets the gold label, and that's what they paid for.",
    found: "Many copies, one label.",
    word: "NFT",
    wordMeans: "A label that there is only one of. It says who owns this.",
    fact: "By 1 May 2022, 32,477 wallets had been given a label for land in a game that wasn't finished.",
    box: 14_690_000,
  },
  // level-peg.json: `price` of blocks 14,745,351 and 14,745,393.
  peg: {
    title: "The dollar that wasn't",
    so: "Only a promise held it up. In May 2022 it broke, and people lost their savings.",
    found: "Only a promise held it up.",
    word: "stablecoin",
    wordMeans: "A coin that is meant to stay worth one dollar. Meant to!",
    fact: "On 10 May 2022 this coin fell from 77.5 cents to 70.6 cents in under eleven minutes.",
    box: 14_745_351,
  },
  // indexers.json, merge-100: up to the last block before the Merge. The box is the first one after it.
  merge: {
    title: "The day the hamsters lay down",
    so: "The wheels stopped, and the light stayed on. They really did that, in September 2022.",
    found: "They changed it. It never stopped.",
    word: "proof of stake",
    wordMeans: "You leave some coins as a promise to be good. If you cheat, you lose some.",
    fact: "By 15 September 2022, people had left 435,746 deposits.",
    box: 15_537_394,
  },
  // level-halt.json: `paidOut`, 148 in the first 25 blocks and none in the 19 after. Only these minutes: some were paid later on.
  halt: {
    title: "The duck and the ticket",
    so: "The shop had used them. If somebody else keeps your duck, you only have a string.",
    found: "The shop had used them.",
    word: "custody",
    wordMeans: "When somebody else looks after your things, and you have to ask for them back.",
    fact: "On 8 November 2022 the shop paid people back 148 times in five minutes. Then it paid nobody for three.",
    box: 15_924_846,
  },
  // level-weekend.json: `price` of this block. The promise: US Treasury, Federal Reserve and FDIC, 12 March 2023.
  weekend: {
    title: "Back on Monday",
    so: "On Monday everybody could see that the dollars were there. So the coin stood up again.",
    found: "The dollars were there on Monday.",
    word: "reserves",
    wordMeans: "The real dollars that are kept behind a digital one.",
    fact: "On Saturday 11 March 2023 somebody sold digital dollars for 83.6 cents each. On Sunday the government said that everybody with money in that bank would get it back.",
    box: 16_803_137,
  },
  // indexers.json, letters-101: up to this box.
  letters: {
    title: "The door that knew",
    so: "Everybody saw it go by. Only one door knows that the letter was theirs.",
    found: "Seen by all, opened by one.",
    word: "stealth address",
    wordMeans: "A new address for just one letter, so nobody can see who it's for.",
    fact: "By 23 December 2026, one post office had sent 25,771 of these letters. Not one says who it's for.",
    box: 26_690_000,
  },
  // indexers.json, letters-101: 14.2 million blocks in 29.4 seconds, up to this box.
  head: {
    title: "One very long question",
    so: "It had read it all already. So whatever you ask, the answer is ready.",
    found: "It knows the whole notebook.",
    word: "indexer",
    wordMeans: "A patient friend who reads the whole notebook once and remembers.",
    fact: "On 24 December 2026 one read 14 million boxes in 29 seconds.",
    box: 26_690_000,
  },
  // pieces.json, merge-100-lamps: 50 rows, and their `blocks` add up to 6,501. The ride itself is on a chain that one company runs, so it's no example.
  locks: {
    title: "Toot",
    so: "Nobody told them to, and they all came. The notebook works like that, too.",
    found: "Nobody in charge. They came.",
    word: "decentralised",
    wordMeans: "Nobody is in charge, so everybody helps.",
    fact: "In September 2022, 50 different addresses made the last 6,501 boxes of the old way. Nobody was in charge.",
    box: 15_537_393,
  },
  // level-head.json: boxes are counted from zero, and this is the last one on the ride, at 12:15:35 UTC.
  morning: {
    title: "The empty box",
    so: "You didn't have to ask anybody. The next box is always open, for everybody.",
    word: "permissionless",
    wordMeans: "You don't have to ask anybody first. You can just join in.",
    fact: "On 24 December 2026 this notebook had 26,700,173 boxes. Then somebody made another one.",
    box: 26_700_172,
  },
};
