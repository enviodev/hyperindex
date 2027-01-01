/** What there is to look at in the den. Where each of them is, src/ride/outside.ts knows. */
export type Subject = "ahead" | "cord" | "friends" | "stool" | "giant" | "sky" | "brings a card" | "board" | "cards" | "row" | "box";
export interface Beat {
  /** The one thing that the picture belongs to. The view goes there, unless it is wherever the view is already. */
  looksAt: Subject;
  /** Seconds from there until something begins. */
  waits: number;
  /** How long it is on after that: so many seconds, until the player has done something, until the last word of it, until the last of the friends has answered, or until the giant has gone. */
  holds: number | "player" | "line" | "friends" | "film";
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
  answered: { looksAt: "friends", waits: 0, holds: "friends", rests: 0, owns: ["lamps"] },
  /** The last of those who have answered can show something. */
  friend: { looksAt: "friends", waits: 0, holds: 1.6, rests: 0, owns: [] },
  ownBox: { looksAt: "stool", waits: 0, holds: "player", rests: 0.8, owns: ["offer"] },
  so: { looksAt: "box", waits: 0, holds: "line", rests: 1, owns: ["so"] },
  giant: { looksAt: "giant", waits: 0, holds: "film", rests: 0, owns: ["film"] },
  sun: { looksAt: "sky", waits: 0.6, holds: "line", rests: 0, owns: ["cheer", "good morning"] },
  /** The Helpline asks whether it can help anybody. One of those who cheer has a card of whoever it has helped, if there is somebody. */
  helped: { looksAt: "brings a card", waits: 0, holds: "line", rests: 0.6, owns: ["card of the helped", "reply"] },
  board: { looksAt: "board", waits: 0, holds: 4, rests: 0.3, owns: ["board"] },
  /** Only for whoever has any. */
  cards: { looksAt: "cards", waits: 0, holds: 1.4, rests: 0, owns: ["cards"] },
  /** What was true about it, and what everybody said about it, in one breath. */
  row: { looksAt: "row", waits: 0, holds: "line", rests: 0, owns: ["real"] },
  question: { looksAt: "box", waits: 0, holds: "line", rests: 0, owns: ["question", "labels"] },
  verdict: { looksAt: "box", waits: 0, holds: "player", rests: 0, owns: ["waiting", "you needn't say"] },
  /** Not for whoever hasn't said. The eyes go back from the box, and everybody round it is glad with a lamp in the air, whatever it was. */
  said: { looksAt: "row", waits: 0, holds: "line", rests: 0.8, owns: ["said"] },
} as const satisfies Record<string, Beat>;
export type BeatId = keyof typeof DEN_BEATS;
/** What may begin in a beat. */
export type OwnedBy<Id extends BeatId> = (typeof DEN_BEATS)[Id]["owns"][number];
export type Beginning = OwnedBy<BeatId>;

/** Seconds from one card to the next: a few of them one by one, and many as somebody deals them out. */
const CARDS = { apart: 0.7, most: 2.1 } as const;
export const secondsBetweenCards = (count: number): number => Math.min(CARDS.apart, CARDS.most / count);
/** Seconds from the board on one side to the cards on the other, in an upright picture that has only one of them in it, and a moment there. */
const ACROSS = 3.5;
/** Seconds that all of the cards take. */
export const secondsForCards = (count: number, isUpright: boolean): number => Math.max(DEN_BEATS.cards.holds + count * secondsBetweenCards(count), isUpright ? ACROSS : 0);

/** Seconds in which nobody touches anything until GM-9 says that nobody has to say, and in which they still can after that. However much somebody plays with the lamp, it is no longer than `most`. */
export const VERDICT_WAITS = { quiet: 12, after: 4, most: 45 } as const;
