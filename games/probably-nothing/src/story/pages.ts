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
}

/**
 * One page for each ride, in crayon, for the exercise book on the desk.
 * Every number was counted in what HyperSync or an indexer read of those days: the comment over a page says of which boxes.
 */
export const PAGES: Partial<Record<PageId, Page>> = {
  // The first block with a transaction in it: 46,147.
  genesis: {
    title: "The boxes that remember",
    so: "Now it stays in there. The very first payment is still in its box, too.",
    found: "What goes in, stays in.",
    word: "blockchain",
    wordMeans: "A long row of boxes. Each one is tied to the one before.",
    fact: "The first payment anybody made here was on 7 August 2015. It's still there.",
  },
  // dao-dolls.json: nine payouts of 258.06 in one transaction.
  // "steal approximately one-third of The DAO's assets" https://www.sec.gov/files/litigation/investreport/34-81207.pdf (read 30 December 2026)
  dao: {
    title: "The very obedient machine",
    so: "One ball, and it paid three times. That's how somebody took almost a third of the club's money.",
    found: "It paid three times for one.",
    word: "smart contract",
    wordMeans: "A machine that does just what its rules say, like a sweet machine.",
    fact: "In June 2016 one machine paid the same 258 ether nine times before it wrote it down.",
  },
  // 4,680,000 to 4,680,043: gas used of 95% or more of the limit.
  kitties: {
    title: "Six places, too many cats",
    so: "You paid more than the cat, so the envelope got in. That week, everybody had to.",
    found: "Whoever pays most goes first.",
    word: "gas",
    wordMeans: "What you pay to get into a box. When it's busy, it costs more.",
    fact: "On 5 December 2017, 40 boxes out of 44 were nearly full.",
  },
  // 10,636,540 to 10,636,583: 75 different transactions with a swap in them, in 538 seconds.
  defi: {
    title: "The shop with nobody in it",
    so: "You took lemons, so the rest cost more. No shopkeeper, and it never shuts.",
    found: "A shop with nobody in it.",
    word: "liquidity pool",
    wordMeans: "Two big piles. You put one thing in, and take the other out.",
    fact: "On 11 August 2020, people used machines like this at least 75 times in nine minutes.",
  },
  // indexers.json, jpegs-101: up to this box.
  jpegs: {
    title: "Four of the same",
    so: "Anybody can have the picture. People paid for the gold label, and there's only one.",
    found: "Many copies, one label.",
    word: "NFT",
    wordMeans: "A label that there is only one of. It says who owns this.",
    fact: "By 1 May 2022, 32,477 wallets had been given a label for land in a game that wasn't finished.",
  },
  // The price in blocks 14,745,351 and 14,745,393.
  // "two digital currencies that lost an estimated $40 billion in 2022" https://www.nbcnews.com/world/asia/crypto-founder-kwon-sentenced-15-years-prison-40-billion-collapse-rcna248790 (read 30 December 2026)
  peg: {
    title: "The dollar that wasn't",
    so: "Only a promise held it up. In May it broke, and people lost their savings.",
    found: "Only a promise held it up.",
    word: "stablecoin",
    wordMeans: "A coin that is meant to stay worth one dollar. Meant to!",
    fact: "On 10 May 2022 this coin fell from 77.5 cents to 70.6 cents in under eleven minutes.",
  },
  // indexers.json, merge-100: up to the last block before the Merge.
  merge: {
    title: "The day the hamsters lay down",
    so: "The wheels stopped, and the light stayed on. They really did that.",
    found: "They changed it. It never stopped.",
    word: "proof of stake",
    wordMeans: "You leave some coins as a promise to be good. If you cheat, you lose some.",
    fact: "By 15 September 2022, people had left 435,746 deposits.",
  },
  // 15,924,846 to 15,924,889: 148 withdrawals in the first 25 blocks and none in the 19 after. Only these minutes: some were paid later on.
  halt: {
    title: "The duck and the ticket",
    so: "The shop had used them. If somebody else keeps your duck, you only have a string.",
    found: "The shop had used them.",
    word: "custody",
    wordMeans: "When somebody else looks after your things, and you have to ask for them back.",
    fact: "On 8 November 2022 the shop paid people back 148 times in five minutes. Then it paid nobody for three.",
  },
  // The price in block 16,803,137. The promise: US Treasury, Federal Reserve and FDIC, 12 March 2023.
  // "Depositors will have access to all of their money starting Monday, March 13." https://home.treasury.gov/news/press-releases/jy1337 (read 30 December 2026)
  weekend: {
    title: "Back on Monday",
    so: "The dollars were only locked in. Once people knew that, the coin stood up again.",
    found: "The dollars were there on Monday.",
    word: "reserves",
    wordMeans: "The real dollars that are kept behind a digital one.",
    fact: "On Saturday 11 March 2023 somebody sold digital dollars for 83.6 cents each. On Sunday the government said that everybody with money in that bank would get it back.",
  },
  // indexers.json, letters-101: up to this box.
  letters: {
    title: "The door that knew",
    so: "Everybody saw it go by. Only one door knows that the letter was theirs.",
    found: "Seen by all, opened by one.",
    word: "stealth address",
    wordMeans: "A new address for just one letter, so nobody can see who it's for.",
    fact: "By 23 December 2026, one post office had sent 25,771 of these letters. Not one says who it's for.",
  },
  // indexers.json, letters-101: 14.2 million blocks in 29.4 seconds, up to this box.
  head: {
    title: "One very long question",
    so: "It had read it all already. So whatever you ask, the answer is ready.",
    found: "It knows the whole notebook.",
    word: "indexer",
    wordMeans: "A patient friend who reads the whole notebook once and remembers.",
    fact: "On 24 December 2026 one read 14 million boxes in 29 seconds.",
  },
  // pieces.json, merge-100-lamps: 50 rows, and their `blocks` add up to 6,501. The ride itself is on a chain that one company runs, so it's no example.
  // "Ethereum developers and wallet teams are building ways for accounts to use post-quantum signatures." https://pq.ethereum.org/faq/ (read 30 December 2026)
  locks: {
    title: "Toot",
    so: "Nobody told them to, and they all came. The notebook works like that, too.",
    found: "Nobody in charge. They came.",
    word: "decentralised",
    wordMeans: "Nobody is in charge, so everybody helps.",
    fact: "In September 2022, 50 different addresses made the last 6,501 boxes of the old way. Nobody was in charge. New locks for the notebook are being worked on now.",
  },
  // Block 26,700,172, at 12:15:35 UTC: boxes are counted from zero.
  morning: {
    title: "The empty box",
    so: "You didn't have to ask anybody. The next box is always open, for everybody.",
    word: "permissionless",
    wordMeans: "You don't have to ask anybody first. You can just join in.",
    fact: "On 24 December 2026 this notebook had 26,700,173 boxes. Then somebody made another one.",
  },
};
