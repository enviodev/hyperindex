import type { Line } from "./script.ts";

// Nobody in here says who built this. That is kept for the last scene.

/** Every time it falls down, except in the dark room. */
export const FELL: Line[] = [["gm9", "Good morning. It fell down. The notebook's fine. It's only the railway."]];
/** Once ever: with the first card, and the first time that somebody goes back. */
export const FIRST_CARD: Line[] = [["gm9", "Somebody's drawn this. They seem to know what happened."]];
export const BACK_UP: Line[] = [["gm9", "Right. From just before. It always goes back up."]];

/** Once ever: the first time that somebody is back in the room with a card. */
export const ON_THE_STRING: Line[] = [["gm9", "That's gone on the string. There's room for more, I'm sorry to say."]];

/** What is said when the wrong thing is there to be done, and after the first go, which only does something small. */
export const TEMPTED = {
  tin: {
    once: ["gm9", "Don't move the tin. It's structural."],
    /** To a friend who has only looked at it for a while. */
    idle: ["gm9", "Nobody's ever pulled it out. I'd like to keep it that way."],
  },
  rubber: {
    offer: ["gm9", "The rubber works now, by the way. Enough people agreed to it. It's meant to be once."],
    once: ["gm9", "That's stayed out. That was the once. Put it down, would you?"],
  },
  cats: { offer: ["serpent", "ser make the box bigger. room for every cat"], once: ["gm9", "That's a size up. Everybody has to carry a copy of that, mind."] },
  yams: { offer: ["serpent", "ser press it. a million yams each. free"], once: ["gm9", "Now everybody's got twice as many. So everything costs twice as much."] },
} satisfies Record<string, { offer?: Line; once: Line; idle?: Line }>;

/** What is written on a card, on the tags that hang from it, and beside its clip. Nobody says these out loud. */
export const WAYS_BACK = {
  back: "Go back a bit",
  backToTheRoom: "Back to the room",
  show: "Show somebody",
  again: "Start again",
  /** To somebody who came by a friend's link and hasn't started. */
  railway: "See the railway",
  areYouSure: ["From the beginning?", "Your cards stay."],
  copied: "Copied. Picture too?",
  gone: "It's on its way",
  /** A page isn't told whether that worked. */
  saved: "Look in your downloads",
  close: "Put it back",
  score: (score: number) => `${score} out of 100.`,
  outOf: "out of 100",
  cards: (cards: number, of: number) => `${cards} ${cards === 1 ? "card" : "cards"} out of ${of}.`,
  pretend: "Pretend.",
  really: "REALLY:",
};
/** Tied to the biscuit tin. */
export const ON_THE_TIN = "Don't move";
/** Read out, and written at the foot of an empty picture, when the next place can't be fetched. */
export const LINE_IS_DOWN = "The line is down. Trying again.";
/** What goes with the link. Only the good one has something else to say than its joke. */
export const POST_STAYED_UP = "There's one good ending. I found it.";
