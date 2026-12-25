import type { RideId } from "./lamp-list.ts";

export type Keepsake = "nothing" | "a wooden block" | "a marble" | "a spare button" | "a lemon" | "a square of carpet" | "a hamster" | "a duck ticket" | "a lunch tin" | "a stamp" | "an order card" | "a door key";
/** What comes home from a ride on which somebody did something themselves. */
const KEEPSAKE_FROM: Partial<Record<RideId, Keepsake>> = {
  genesis: "a wooden block", dao: "a marble", kitties: "a spare button", defi: "a lemon", jpegs: "a square of carpet", merge: "a hamster",
  halt: "a duck ticket", weekend: "a lunch tin", letters: "a stamp", head: "an order card", locks: "a door key",
};

/** What a postcard says, for somebody who has never owned a coin and never means to. */
export interface PostcardWords {
  /** The block and the second it was made. */
  block: number;
  time: number;
  question: string;
  answer: string;
  /** Under the answer. */
  remark: string;
  keepsake: Keepsake;
}

/** Every number is what an indexer counted, or stands in the block itself. The tests hold them against the recordings. */
export const POSTCARDS: Record<RideId, Omit<PostcardWords, "keepsake"> & { chain: "Ethereum" | "Base" }> = {
  genesis: { chain: "Ethereum", block: 46147, time: 1438918233, question: "I went back to 2015 to see the first payment anybody made here. How big was it?", answer: "0.000000000000031337", remark: "Of one coin. Everybody starts somewhere." },
  dao: { chain: "Ethereum", block: 1920000, time: 1469020840, question: "A club with a fortune and no boss did everything by voting. How many votes did it get?", answer: "5,550", remark: "Then somebody found a hole in the rules. There's no vote for that." },
  kitties: { chain: "Ethereum", block: 4680024, time: 1512482627, question: "In 2017, cartoon cats jammed a computer the size of the world. How many were born?", answer: "370,788", remark: "Nobody had to feed them. That was the innovation." },
  defi: { chain: "Ethereum", block: 10636559, time: 1597121227, question: "Half a billion dollars went into a coin named after a vegetable. How often did it change its mind about how much of it there was?", answer: "16 times", remark: "The second one broke it. It did fourteen more." },
  jpegs: { chain: "Ethereum", block: 14688909, time: 1651367274, question: "One night, a crowd paid a fortune in fees for land that didn't exist yet. How many got some?", answer: "32,477", remark: "That's a small town. With no roads, and no town." },
  peg: { chain: "Ethereum", block: 14745374, time: 1652141187, question: "A coin promised to stay worth a dollar, and didn't. How many times did somebody use the way out?", answer: "18,574", remark: "In six days. Whoever left made it worth less for the next." },
  merge: { chain: "Ethereum", block: 15537394, time: 1663224179, question: "They changed the engine of a moving train. Before that, how many deposits did people put down to run the new one?", answer: "435,746", remark: "\"When do we get it back?\" they asked. \"Yes,\" said the plan." },
  halt: { chain: "Ethereum", block: 15924870, time: 1667905175, question: "A shop that minded other people's money used a coin it had printed itself. How many wallets sent that coin on, that week?", answer: "9,475", remark: "I looked at the last one that got out. Mind your own duck." },
  weekend: { chain: "Ethereum", block: 16803137, time: 1678517039, question: "The bank was shut until Monday. How many digital dollars went through one small door on the Saturday?", answer: "1,388,364,922", remark: "On Monday, a dollar was a dollar again." },
  letters: { chain: "Ethereum", block: 17660727, time: 1688961275, question: "People post money in sealed envelopes, in public, and only the right person can tell it's theirs. How many so far?", answer: "25,771", remark: "Everybody else just sees a letter." },
  head: { chain: "Ethereum", block: 26700172, time: 1798114535, question: "I rode to the newest page there was. How many digital dollars had changed hands in the few thousand before it?", answer: "17,599,725,844", remark: "Then they made another page. They make one every twelve seconds." },
  locks: { chain: "Base", block: 40736527, time: 1768262401, question: "How many little accounts, the kind that can be taught a new lock, were up and about in two hours?", answer: "9,207", remark: "One lamp was never going to do it. You only had to ask." },
  morning: { chain: "Ethereum", block: 26700172, time: 1798114535, question: "Anybody can read the whole notebook. How many people do you need for that?", answer: "One more", remark: "Good morning." },
};

/** What a player's own card says. Without a keepsake, nothing is drawn in its place. The head of the chain is wherever it was that day. */
export function wordsFor(ride: RideId, { byHand = true, block }: { byHand?: boolean; block?: { number: number; time: number } } = {}): PostcardWords {
  const { block: number, time, question, answer, remark } = POSTCARDS[ride];
  const keepsake = (byHand && KEEPSAKE_FROM[ride]) || "nothing";
  // The recorded answer goes with the recorded block, and only there.
  if (ride !== "head" || !block || block.number === number) return { block: number, time, question, answer, remark, keepsake };
  return { block: block.number, time: block.time, question: "I rode to the newest page there was, and read it. How long until there was a newer one?", answer: "12 seconds", remark: "They've never stopped since 2015. I had to come home for tea.", keepsake };
}

export const dateOf = (time: number): string => new Date(time * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
