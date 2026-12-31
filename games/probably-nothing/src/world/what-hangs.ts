import type { Bay } from "./hall-plan.ts";
import type { StyleId } from "./looks.ts";
import type { Decal } from "./prints.ts";

/** Something on a wall, and where: see `bayZ` in hall-plan.ts. The bay is kept for it, so no shelf, note or hole gets there. */
export interface Hanging extends Bay {
  print: Decal;
  behind: number;
  /** Somebody speaks of it while it is still far away, so the bay before it is kept free as well. */
  isSpokenOf?: true;
}
/** By the number of the hall. */
export type Hangings = Readonly<Record<number, Hanging>>;

/** The shelf of the bay before is between a print and whoever comes along, and hides that much of the wall. */
const BEHIND = 0.75;
const at = (side: -1 | 1, bay: number, print: Decal, behind = BEHIND): Hanging => ({ side, bay, print, behind });
const [LEFT, RIGHT] = [-1, 1] as const;

/**
 * What somebody has drawn or put up, each once in the whole game, in the hall that it was written for. A hall has at most three things to read: tags,
 * these and cards. Where there is something to do, to take or to choose, there is none.
 */
export const HANGS: Partial<Record<StyleId, Hangings>> = {
  nursery: { 3: at(LEFT, 1, "piggy"), 7: at(RIGHT, 2, "guess") },
  courthouse: { 0: at(RIGHT, 2, "comeIn"), 7: at(LEFT, 2, "bubble") },
  wool: { 6: at(LEFT, 2, "moon", 1) },
  theatre: { 8: at(LEFT, 1, "generousPigeon") },
  towers: { 0: at(LEFT, 2, "family"), 1: at(LEFT, 2, "sun") },
  bank: { 8: at(LEFT, 3, "noRunning") },
  cutouts: { 3: at(LEFT, 2, "smile"), 7: at(RIGHT, 3, "peeking") },
  unfinished: { 3: at(LEFT, 2, "cake"), 6: at(LEFT, 1, "wetPaint") },
  lightsOn: { 8: at(RIGHT, 2, "pressOne") },
  morning: { 4: at(RIGHT, 2, "bridge"), 5: at(LEFT, 3, "knock") },
};

/** What Grandad thinks of it all, from ride to ride: `RUNNING_GAGS` in src/story/running-gags.ts, and `NEW_THINGS` in src/ride/hall-book.ts have the same halls. He writes in this story and in no other. */
export const FROM_GRANDAD: Partial<Record<StyleId, Hangings>> = {
  nursery: { 6: at(LEFT, 2, "niceIdea") },
  courthouse: { 5: at(LEFT, 2, "inCharge") },
  market: { 1: at(LEFT, 2, "realFarm") },
  theatre: { 2: at(LEFT, 2, "monkeyToo") },
  makeBelieve: { 2: at(RIGHT, 3, "inASock") },
  cutouts: { 2: at(LEFT, 2, "myCurtains") },
  unfinished: { 0: at(LEFT, 3, "fiveDollars") },
  // GM-9 speaks of it, and looks at 6.45 m: src/story/script.ts.
  morning: { 6: { ...at(LEFT, 2, "changedMyMind", 0.6), isSpokenOf: true } },
};
