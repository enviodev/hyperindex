/** What there is to look at in the den. Where each of them is, src/ride/outside.ts knows. */
export type Subject = "ahead" | "cord" | "friends" | "stool" | "giant" | "sky" | "row" | "board" | "cards";
export interface Beat {
  /** The one thing that the picture belongs to. The view goes there, unless it is wherever the view is already. */
  looksAt: Subject;
  /** Seconds from there until something begins. */
  waits: number;
  /** How long it is on after that: so many seconds, until the player has done something, until the last word of it, or until the giant has gone. */
  holds: number | "player" | "line" | "film";
  /** Seconds in which nothing else begins once that is over. */
  rests: number;
  /** All that may begin by itself in it. Whoever wants something in the den puts it here, and one of them at most is there to be looked at. */
  owns: readonly string[];
}

/**
 * The end of the game, from the wagon that stands to the last word, one thing at a time and in this order. src/ride/outside.ts plays it. Whatever answers
 * the player may do that at any time, and what only stands there is no part of it.
 */
export const DEN_BEATS = {
  arrives: { looksAt: "ahead", waits: 0, holds: 1.2, rests: 0, owns: [] },
  asked: { looksAt: "cord", waits: 0, holds: "player", rests: 0, owns: ["whistle"] },
  answered: { looksAt: "friends", waits: 0, holds: 2.55, rests: 0, owns: ["lamps"] },
  /** The last of those who have answered can show something. */
  friend: { looksAt: "friends", waits: 0, holds: 1.6, rests: 0, owns: [] },
  ownBox: { looksAt: "stool", waits: 0, holds: "player", rests: 0.8, owns: ["offer"] },
  so: { looksAt: "stool", waits: 0, holds: "line", rests: 1, owns: ["so"] },
  giant: { looksAt: "giant", waits: 0, holds: "film", rests: 0, owns: ["film"] },
  sun: { looksAt: "sky", waits: 0.6, holds: "line", rests: 0.6, owns: ["good morning", "cheer"] },
  row: { looksAt: "row", waits: 0, holds: "line", rests: 0.8, owns: ["real"] },
  board: { looksAt: "board", waits: 0, holds: 6, rests: 0, owns: ["board"] },
  cards: { looksAt: "cards", waits: 0, holds: 1.2, rests: 0, owns: ["cards"] },
  question: { looksAt: "sky", waits: 0, holds: "line", rests: 0.8, owns: ["question"] },
} as const satisfies Record<string, Beat>;
export type BeatId = keyof typeof DEN_BEATS;
/** What may begin in a beat. */
export type OwnedBy<Id extends BeatId> = (typeof DEN_BEATS)[Id]["owns"][number];
export type Beginning = OwnedBy<BeatId>;

/** Seconds from one card to the next. */
const CARD = 0.7;
export const secondsBetweenCards = (_count: number): number => CARD;
