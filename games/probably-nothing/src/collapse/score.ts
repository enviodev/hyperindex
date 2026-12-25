import { CARDS, type CardId } from "./cards.ts";

/** What one number out of 100 is made of. It only ever goes up. Speed, wrong answers and sharing are nobody's business. */
export interface Deeds {
  /** Jobs done with one's own hand, and how many there are to do. */
  jobs: number;
  ofJobs: number;
  cards: readonly CardId[];
  /** Ines's envelopes that were read. */
  stamps: number;
  ofStamps: number;
  /** Things that didn't match the rest, one on each ride. */
  oddOnes: number;
  ofOddOnes: number;
  /** Asked the machine something that wasn't on anybody's list. */
  hasAsked: boolean;
}
export interface Marked {
  score: number;
  mark: string;
  cards: number;
  of: number;
}

const WORTH = { jobs: 47, cards: 28, stamps: 12, oddOnes: 10, asked: 3 };
const MARKS: readonly [from: number, mark: string][] = [
  [100, "All of it. Even the tin."],
  [80, "The best one. Don't tell the duck."],
  [60, "Very very good."],
  [40, "Very good. Stops for things."],
  [20, "Good. Mostly ducks."],
  [0, "You came! The duck is pleased."],
];

export const markOf = (score: number): string => MARKS.find(([from]) => score >= from)![1];
export function scoreOf({ jobs, ofJobs, cards, stamps, ofStamps, oddOnes, ofOddOnes, hasAsked }: Deeds): Marked {
  const found = CARDS.filter(({ id }) => cards.includes(id)).length;
  const share = (done: number, of: number) => (of ? Math.min(1, done / of) : 1);
  // Rounded down, so only somebody who has done everything gets all of it.
  const score = Math.floor(WORTH.jobs * share(jobs, ofJobs) + WORTH.cards * share(found, CARDS.length) + WORTH.stamps * share(stamps, ofStamps) + WORTH.oddOnes * share(oddOnes, ofOddOnes) + (hasAsked ? WORTH.asked : 0) + 1e-9);
  return { score, mark: markOf(score), cards: found, of: CARDS.length };
}
