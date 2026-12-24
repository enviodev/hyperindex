import type { ChapterId } from "../../shared/chapters.ts";

/**
 * What a lamp can be. A link holds places in these lists and nothing else, so nobody can write to anybody.
 * Links are kept for years: add to the end of a list, and never move, remove or reuse an entry.
 */
export const LAMP_NAMES = [
  "Otto", "Biscuit", "Mabel", "Pudding", "Gerald", "Clementine", "Waffles", "Doris",
  "Button", "Marmalade", "Pip", "Teapot", "Winifred", "Noodle", "Bernard", "Custard",
  "Olive", "Pickle", "Hector", "Dumpling", "Agnes", "Toffee", "Rupert", "Crumpet",
  "Mildred", "Pebble", "Norman", "Nutmeg", "Edith", "Sprout", "Humphrey", "Muffin",
  "Betty", "Radish", "Clive", "Jellybean", "Maud", "Turnip", "Percy", "Treacle",
  "Hazel", "Spud", "Wilbur", "Pancake", "Ethel", "Acorn", "Basil", "Conker",
  "Ginger", "Mitten", "Stanley", "Bramble", "Flora", "Gherkin", "Monty", "Crouton",
  "Ivy", "Thimble", "Cuthbert", "Bobbin", "Peggy", "Sprocket", "Walter", "Snowdrop",
] as const;

/** Seen in the dark, as light. */
export const LAMP_COLORS = ["#ffd08a", "#ff9a6b", "#ffe9c4", "#f7a8b8", "#b7e3a1", "#9fd6ff", "#ffcf4d", "#d9b8ff", "#ffb347", "#8fe0c8"] as const;

export const KEEPSAKES = [
  "nothing", "a wooden block", "a marble", "a spare button", "a lemon", "a square of carpet", "a hamster",
  "a duck ticket", "a lunch tin", "a stamp", "an order card", "a door key",
] as const;
export type Keepsake = (typeof KEEPSAKES)[number];

/** `morning` is the last ride: it goes over the blocks of `head` again. */
export type RideId = Exclude<ChapterId, "dyor"> | "morning";
export const RIDES = ["genesis", "dao", "kitties", "defi", "jpegs", "peg", "merge", "halt", "weekend", "letters", "head", "locks", "morning"] as const satisfies readonly RideId[];

const FROM: Partial<Record<RideId, Keepsake>> = {
  genesis: "a wooden block", dao: "a marble", kitties: "a spare button", defi: "a lemon", jpegs: "a square of carpet", merge: "a hamster",
  halt: "a duck ticket", weekend: "a lunch tin", letters: "a stamp", head: "an order card", locks: "a door key",
};
/** What comes home from a ride on which somebody did something themselves. */
export const keepsakeFrom = (ride: RideId): Keepsake => FROM[ride] ?? "nothing";
